import { ChevronRight, Play } from 'lucide-react'
import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import type { HistoryImport, TalkStats, YearStats } from '@/api/types'
import { Avatar } from '@/components/Avatar'
import { displayName } from '@/lib/files'
import { t } from '@/lib/i18n'
import { num } from '@/lib/stats'
import { useStore } from '@/store'
import { Segmented } from '../settings-parts/kit'
import { Details } from './Details'
import { Wrapped } from './Wrapped'

const SHOWN = 10
/** While an import runs the numbers grow; counting everything again is not free. */
const REFRESH_MS = 60_000

/** How much you wrote with whom, the import of everything, and the year in review. */
export function StatsPage() {
  const [year, setYear] = useState(() => new Date().getFullYear())
  const [stats, setStats] = useState<YearStats | null>(null)
  const [failed, setFailed] = useState(false)
  const [show, setShow] = useState(false)
  const history = useStore((s) => s.history)
  const running = history?.state === 'running'

  useEffect(() => {
    getClient()
      .historyImport()
      .then((h) => useStore.setState({ history: h }))
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    let alive = true
    const load = (): void =>
      void getClient()
        .yearStats(year)
        .then((s) => {
          if (!alive) return
          setStats(s)
          setFailed(false)
        })
        .catch(() => alive && setFailed(true))
    load()
    const timer = running ? window.setInterval(load, REFRESH_MS) : undefined
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [year, running])

  const years = stats ? [...stats.years.slice(0, 4), 0] : [year]
  return (
    <main className="page stats-page scroll">
      <div className="stats-body">
        <header>
          <h1>Numbers</h1>
          <Segmented
            label="Year"
            value={year}
            options={years.map((y) => ({ value: y, label: y === 0 ? t('Everything') : String(y) }))}
            onChange={setYear}
          />
        </header>
        {history && history.chats > 0 && <ImportCard history={history} />}
        {failed && !stats && <p role="alert">Could not count your messages.</p>}
        {!stats && !failed && <span className="spinner" role="status" aria-label="Loading" />}
        {stats && stats.all.total === 0 && <p>No messages in this year yet.</p>}
        {stats && stats.all.total > 0 && (
          <>
            <dl className="stat-tiles">
              <Tile label="Messages" value={num(stats.all.total)} />
              <Tile label="Sent by you" value={num(stats.all.mine)} />
              <Tile label="People" value={num(stats.people_count)} />
              <Tile label="Words by you" value={num(stats.all.my_words)} />
            </dl>
            {stats.people.length > 0 && (
              <button type="button" className="wrapped-card" onClick={() => setShow(true)}>
                <span>
                  <b>{year === 0 ? t('Your Wrapped') : t('Your Wrapped {0}', year)}</b>
                  <span>
                    {history && history.chats > 0 && history.state !== 'done'
                      ? 'Not everything is in yet, so the numbers still grow.'
                      : 'Who, when and how much, in ten steps.'}
                  </span>
                </span>
                <Play size={22} fill="currentColor" aria-hidden="true" />
              </button>
            )}
            <Ranking key={`p${year}`} title="People" list={stats.people} />
            <Ranking key={`g${year}`} title="Groups" list={stats.groups} />
          </>
        )}
      </div>
      {show && stats && <Wrapped stats={stats} onClose={() => setShow(false)} />}
    </main>
  )
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}

function ImportCard({ history: h }: { history: HistoryImport }) {
  const [busy, setBusy] = useState(false)
  const on = h.state === 'running' || h.state === 'phone' || h.state === 'offline'
  // Without the phone it is about messages: only the phone can tell whether a chat is complete.
  const adding = on && !h.ask_phone
  const set = (run: boolean, askPhone = false): void => {
    setBusy(true)
    getClient()
      .setHistoryImport(run, askPhone)
      .then((next) => useStore.setState({ history: next }))
      .catch(() => useStore.getState().showToast('Could not start the import', { tone: 'error' }))
      .finally(() => setBusy(false))
  }
  const askPhone = (): void =>
    useStore.getState().openDialog({
      type: 'confirm',
      title: 'Ask your phone for the rest?',
      text: 'WhatsApp shows “sync complete” on your phone for every 50 messages, so expect hundreds of notifications. Best done at night, with notifications of WhatsApp off. It can take hours, and you can pause it here.',
      action: 'Ask my phone',
      run: () => set(true, true),
    })
  const line = {
    idle:
      h.waiting > 0
        ? 'There are older messages on this computer that are not in your chats yet. Adding them does not touch your phone.'
        : 'What WhatsApp gave this computer is in your chats. Your phone may have more, from before that.',
    running: h.ask_phone
      ? 'Leave Atrium open and your phone on the internet. This can take hours.'
      : 'Adding what is on this computer. This takes a few minutes.',
    phone: 'Your phone does not answer. Open WhatsApp on it; Atrium tries again by itself.',
    offline: 'WhatsApp is not connected. Atrium goes on when it is.',
    done: 'Everything your phone has is here.',
  }[h.state]
  return (
    <section className="import-card" aria-label="All of WhatsApp">
      <div className="import-head">
        <div>
          <h2>All of WhatsApp</h2>
          <p>{line}</p>
        </div>
        {on ? (
          <button type="button" className="btn" disabled={busy} onClick={() => set(false)}>
            Pause
          </button>
        ) : h.waiting > 0 ? (
          <button type="button" className="btn primary" disabled={busy} onClick={() => set(true)}>
            Add them
          </button>
        ) : (
          h.state !== 'done' && (
            <button type="button" className="btn" disabled={busy} onClick={askPhone}>
              Ask my phone…
            </button>
          )
        )}
      </div>
      <progress
        max={adding ? h.messages + h.waiting : h.chats}
        value={adding ? h.messages : h.done}
        aria-label={adding ? 'Messages that are in your chats' : 'Chats that are complete'}
      />
      <p className="import-state" role="status">
        {!adding && <span>{t('{0} of {1} chats complete', num(h.done), num(h.chats))}</span>}
        <span>{t('{0} messages here', num(h.messages))}</span>
        {adding && h.waiting > 0 && (
          <span>
            {h.waiting === 1 ? '1 message to go' : t('{0} messages to go', num(h.waiting))}
          </span>
        )}
        {on && h.chat && <span className="truncate">{displayName(h.chat)}</span>}
      </p>
    </section>
  )
}

function Ranking({ title, list }: { title: string; list: TalkStats[] }) {
  const [all, setAll] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  if (list.length === 0) return null
  const most = list[0]!.total
  return (
    <section>
      <div className="rank-head">
        <h2>{title}</h2>
        <p aria-hidden="true">
          <span className="key-me">You</span> <span className="key-them">Others</span>
        </p>
      </div>
      <ol className="rank">
        {list.slice(0, all ? undefined : SHOWN).map((p, i) => (
          <li key={p.key}>
            <button
              type="button"
              className="rank-row"
              aria-expanded={open === p.key}
              onClick={() => setOpen(open === p.key ? null : p.key)}
            >
              <span className="rank-nr">{i + 1}</span>
              <Avatar name={p.title} seed={p.key} url={p.avatar_url} size={36} />
              <span className="rank-main">
                <span className="truncate">
                  <bdi>{displayName(p.title) || 'Unnamed chat'}</bdi>
                </span>
                <span
                  className="rank-bar"
                  aria-hidden="true"
                  style={{ width: `${(p.total / most) * 100}%` }}
                >
                  <i className="me" style={{ flexGrow: p.mine }} />
                  <i className="them" style={{ flexGrow: p.total - p.mine }} />
                </span>
              </span>
              <b>{num(p.total)}</b>
              <ChevronRight size={16} aria-hidden="true" />
            </button>
            {open === p.key && <Details stats={p} title={displayName(p.title)} group={p.group} />}
          </li>
        ))}
      </ol>
      {list.length > SHOWN && (
        <button type="button" className="link-btn" onClick={() => setAll(!all)}>
          {all ? 'Show less' : `Show ${list.length - SHOWN} more`}
        </button>
      )}
    </section>
  )
}
