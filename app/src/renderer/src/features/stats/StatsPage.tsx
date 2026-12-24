import { ChevronRight, Play } from 'lucide-react'
import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import type { TalkStats, YearStats } from '@/api/types'
import { Avatar } from '@/components/Avatar'
import { displayName } from '@/lib/files'
import { histories, isImporting } from '@/lib/history'
import { t } from '@/lib/i18n'
import { num } from '@/lib/stats'
import { useStore } from '@/store'
import { Segmented } from '../settings-parts/kit'
import { Details } from './Details'
import { Imports } from './Imports'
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
  const running = !!history?.some(isImporting)

  useEffect(() => {
    const load = (): void =>
      void getClient()
        .historyImport()
        .then((answer) => useStore.setState({ history: histories(answer) }))
        .catch(() => undefined)
    load()
    // News comes in by itself. This is for when some of it got lost.
    const timer = running ? window.setInterval(load, REFRESH_MS) : undefined
    return () => window.clearInterval(timer)
  }, [running])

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
        {history && <Imports list={history} />}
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
                    {running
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
