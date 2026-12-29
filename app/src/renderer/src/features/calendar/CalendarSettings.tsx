import { Plus } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { Calendar, CalendarAccount, CalendarPlace } from '@/api/calendar'
import { getClient } from '@/api/session'
import { useNow } from '@/hooks/useNow'
import { logoOf, sourcesOf, type CalendarSource } from '@/lib/calendarSources'
import { td } from '@/lib/i18n'
import { formatMoment } from '@/lib/time'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { canSignInHere, useCalendar, useCanConnect } from '@/store/calendar'
import { errorMessage } from '../dialogs/kit'
import { Group, Problem, Row } from '../settings-parts/kit'
import { CalendarMark } from './CalendarMark'

const REMOVE_HERE =
  'Atrium forgets the sign-in and deletes its copy of these calendars on this computer. Your calendars themselves stay as they are.'
const REMOVE_THERE =
  'The Cloud forgets the sign-in and deletes its copy of these calendars, so they are gone on all your computers and in the browser. Your calendars themselves stay as they are.'

const STATES: Record<CalendarAccount['state'], string> = {
  connecting: 'Connecting…',
  connected: 'Connected',
  offline: 'Offline',
  needs_sign_in: 'Sign in again',
}

const countOf = (calendars: Calendar[]): string =>
  calendars.length === 1 ? '1 calendar' : `${calendars.length} calendars`

const hasProblem = (a: CalendarAccount): boolean =>
  a.state === 'needs_sign_in' || a.state === 'offline'

/** Chooses the logo of the account that a calendar comes from. */
function LogoButton({ calendar, name }: { calendar?: Calendar; name: string }) {
  const can = useCalendar((s) => !!s.overview?.logos)
  if (!can || !calendar) return null
  return (
    <button
      type="button"
      className="btn quiet"
      aria-label={`Logo of ${name}`}
      onClick={() =>
        useStore.getState().openDialog({ type: 'calendar-logo', calendarId: calendar.id, name })
      }
    >
      Logo
    </button>
  )
}

export function CalendarSettings() {
  const accounts = useCalendar((s) => s.overview?.accounts)
  const { openDialog } = useStore.getState()
  const canConnect = useCanConnect()
  return (
    <Group title="Calendars">
      {accounts?.map((a) => (
        <AccountRow key={a.id} account={a} />
      ))}
      {!canConnect ? (
        <Row
          id="add-calendar"
          title="Calendars are on your computer"
          hint="You connect and remove them in Atrium on your computer."
        />
      ) : (
        <>
          {!accounts?.length && (
            <div className="srow stacked">
              <div className="srow-text">
                <b>No calendars yet</b>
                <span>
                  Your appointments next to your chats and mail: Calendar by Infaris, Google,
                  iCloud, Outlook or any other.
                </span>
              </div>
            </div>
          )}
          <div className="srow srow-foot">
            <button
              className="btn"
              type="button"
              id="s-add-calendar"
              onClick={() => openDialog({ type: 'calendar-add' })}
            >
              <Plus size={15} aria-hidden="true" /> Connect a calendar
            </button>
          </div>
          {!isWebVersion && <OnThisComputer />}
        </>
      )}
    </Group>
  )
}

/** What is connected on this computer, while the app can show the calendars of the Cloud. */
function OnThisComputer() {
  const overview = useCalendar((s) => s.overview)
  const [place, setPlace] = useState<CalendarPlace | null>(null)
  const [left, setLeft] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { openDialog, showToast } = useStore.getState()
  useEffect(() => {
    let gone = false
    getClient()
      .calendar.place()
      .then((p) => !gone && setPlace(p))
      .catch(() => undefined) // without an answer there is nothing to offer
    return () => {
      gone = true
    }
  }, [overview])
  if (!place?.here.length || (!place.there && !place.name)) return null

  const move = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const done = await getClient().calendar.move()
      setLeft(Object.fromEntries(done.left.map((l) => [l.id, l.error])))
      await useCalendar.getState().load()
      if (!done.left.length) showToast('Your calendars are in the Cloud now', { tone: 'done' })
    } catch (e) {
      setError(errorMessage(e))
    }
    setBusy(false)
  }
  const remove = (a: CalendarAccount): void =>
    openDialog({
      type: 'confirm',
      title: `Remove ${a.name}?`,
      text: REMOVE_HERE,
      action: 'Remove',
      danger: true,
      run: async () => {
        await getClient().calendar.removeAccount(a.id)
        await useCalendar.getState().load()
        showToast(`Removed ${a.name}`, { tone: 'done' })
      },
    })
  return (
    <>
      <Row
        id="move-calendars"
        title="Move the calendars of this computer to the Cloud"
        hint="They then work on all your computers and in the browser, also when this computer is off. Their sign-ins go along. The server can read them while it runs."
      >
        <button className="btn" type="button" disabled={busy} onClick={() => void move()}>
          {busy ? 'Moving…' : 'Move'}
        </button>
      </Row>
      {error && <Problem text={error} />}
      {place.here
        .filter((a) => place.there || left[a.id])
        .map((a) => (
          <div key={a.id} className="srow account">
            <CalendarMark />
            <div className="srow-text">
              <b className="truncate">
                <bdi>{a.name}</bdi>
              </b>
              <span>
                {place.there
                  ? 'Still on this computer. It does not show while your calendars come from the Cloud.'
                  : 'Still on this computer.'}
              </span>
              {left[a.id] && <Problem text={td(left[a.id]!)} />}
            </div>
            {place.there && (
              <div className="srow-actions">
                <button type="button" className="btn quiet" onClick={() => remove(a)}>
                  Remove
                </button>
              </div>
            )}
          </div>
        ))}
    </>
  )
}

function AccountRow({ account: a }: { account: CalendarAccount }) {
  const calendars = useCalendar((s) => s.overview?.calendars)
  const { own, sources } = useMemo(() => sourcesOf(a, calendars ?? []), [a, calendars])
  const logos = useCalendar((s) => s.overview?.logos)
  const server = useCalendar((s) => !!s.overview?.server)
  const canConnect = useCanConnect()
  const canSignIn = canConnect && canSignInHere(a.provider)
  const now = useNow()
  const [error, setError] = useState<string | null>(null)
  const { openDialog, showToast } = useStore.getState()
  const problem = hasProblem(a)
  const about = [
    STATES[a.state],
    a.email !== a.name && a.email,
    // What comes along with it has rows of its own, with their calendars.
    (own.length > 0 || sources.length === 0) && countOf(own),
    a.state === 'offline' && a.synced_at ? `last seen ${formatMoment(a.synced_at, now)}` : '',
  ]
  const remove = (): void =>
    openDialog({
      type: 'confirm',
      title: `Remove ${a.name}?`,
      text: server ? REMOVE_THERE : REMOVE_HERE,
      action: 'Remove',
      danger: true,
      run: async () => {
        await getClient().calendar.removeAccount(a.id)
        await useCalendar.getState().load()
        showToast(`Removed ${a.name}`, { tone: 'done' })
      },
    })
  return (
    <>
      <div className="srow account">
        <CalendarMark calendar={own[0]} logo={logoOf(logos, a.id)} />
        <div className="srow-text">
          <b className="truncate">
            <bdi>{a.name}</bdi>
          </b>
          <span className="truncate">
            <span className={`status-dot${problem ? ' warn' : ' ok'}`} />{' '}
            {about.filter(Boolean).join(' · ')}
          </span>
          {problem && a.error && <span>{td(a.error)}</span>}
          {a.state === 'needs_sign_in' && canConnect && !canSignIn && (
            <span>Sign in again in the app on your computer.</span>
          )}
          {a.secret_in === 'file' && (
            <span>No keychain on this computer: the password is in a file only you can read.</span>
          )}
          {error && <Problem text={error} />}
        </div>
        <div className="srow-actions">
          {a.state === 'needs_sign_in' && canSignIn && (
            <button
              type="button"
              className="btn"
              onClick={() => openDialog({ type: 'calendar-add', account: a })}
            >
              Sign in
            </button>
          )}
          {a.state === 'offline' && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setError(null)
                getClient()
                  .calendar.reconnect(a.id)
                  .catch((e: unknown) => setError(errorMessage(e)))
              }}
            >
              Reconnect
            </button>
          )}
          {a.provider === 'infaris' && a.state === 'connected' && !isWebVersion && (
            <button
              type="button"
              className="btn quiet"
              onClick={() => openDialog({ type: 'calendar-mail', accountId: a.id })}
            >
              Mailboxes
            </button>
          )}
          <LogoButton calendar={own[0]} name={a.name} />
          {canConnect && (
            <button type="button" className="btn quiet" onClick={remove}>
              Remove
            </button>
          )}
        </div>
      </div>
      {sources.map((s) => (
        <SourceRow key={s.group} source={s} through={a} />
      ))}
    </>
  )
}

/** An account that you connected in Calendar by Infaris. You change and remove it there. */
function SourceRow({ source, through: a }: { source: CalendarSource; through: CalendarAccount }) {
  const logos = useCalendar((s) => s.overview?.logos)
  const name = source.email ?? source.provider
  const about = [
    STATES[a.state],
    source.email && source.provider,
    countOf(source.calendars),
    `through ${a.name}`,
  ]
  return (
    <div className="srow account">
      <CalendarMark calendar={source.calendars[0]} logo={logoOf(logos, a.id, source.group)} />
      <div className="srow-text">
        <b className="truncate">
          <bdi>{name}</bdi>
        </b>
        <span className="truncate">
          <span className={`status-dot${hasProblem(a) ? ' warn' : ' ok'}`} />{' '}
          {about.filter(Boolean).join(' · ')}
        </span>
      </div>
      <div className="srow-actions">
        <LogoButton calendar={source.calendars[0]} name={name} />
      </div>
    </div>
  )
}
