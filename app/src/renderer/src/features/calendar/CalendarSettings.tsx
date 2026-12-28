import { CalendarDays, Plus } from 'lucide-react'
import { useState } from 'react'
import type { CalendarAccount } from '@/api/calendar'
import { getClient } from '@/api/session'
import { useNow } from '@/hooks/useNow'
import { td } from '@/lib/i18n'
import { formatMoment } from '@/lib/time'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { errorMessage } from '../dialogs/kit'
import { Group, Problem, Row } from '../settings-parts/kit'

const STATES: Record<CalendarAccount['state'], string> = {
  connecting: 'Connecting…',
  connected: 'Connected',
  offline: 'Offline',
  needs_sign_in: 'Sign in again',
}

export function CalendarSettings() {
  const accounts = useCalendar((s) => s.overview?.accounts)
  const { openDialog } = useStore.getState()
  return (
    <Group title="Calendars">
      {accounts?.map((a) => (
        <AccountRow key={a.id} account={a} />
      ))}
      {isWebVersion ? (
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
        </>
      )}
    </Group>
  )
}

function AccountRow({ account: a }: { account: CalendarAccount }) {
  const count = useCalendar(
    (s) => s.overview?.calendars.filter((c) => c.account_id === a.id).length ?? 0,
  )
  const now = useNow()
  const [error, setError] = useState<string | null>(null)
  const { openDialog, showToast } = useStore.getState()
  const problem = a.state === 'needs_sign_in' || a.state === 'offline'
  const about = [
    STATES[a.state],
    a.email !== a.name && a.email,
    count === 1 ? '1 calendar' : `${count} calendars`,
    a.state === 'offline' && a.synced_at ? `last seen ${formatMoment(a.synced_at, now)}` : '',
  ]
  const remove = (): void =>
    openDialog({
      type: 'confirm',
      title: `Remove ${a.name}?`,
      text: 'Atrium forgets the sign-in and deletes its copy of these calendars on this computer. Your calendars themselves stay as they are.',
      action: 'Remove',
      danger: true,
      run: async () => {
        await getClient().calendar.removeAccount(a.id)
        await useCalendar.getState().load()
        showToast(`Removed ${a.name}`)
      },
    })
  return (
    <div className="srow account">
      <span className="mail-mark" aria-hidden="true">
        <CalendarDays size={17} />
      </span>
      <div className="srow-text">
        <b className="truncate">
          <bdi>{a.name}</bdi>
        </b>
        <span className="truncate">
          <span className={`status-dot${problem ? ' warn' : ' ok'}`} />{' '}
          {about.filter(Boolean).join(' · ')}
        </span>
        {problem && a.error && <span>{td(a.error)}</span>}
        {a.secret_in === 'file' && (
          <span>No keychain on this computer: the password is in a file only you can read.</span>
        )}
        {error && <Problem text={error} />}
      </div>
      <div className="srow-actions">
        {a.state === 'needs_sign_in' && !isWebVersion && (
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
        {!isWebVersion && (
          <button type="button" className="btn quiet" onClick={remove}>
            Remove
          </button>
        )}
      </div>
    </div>
  )
}
