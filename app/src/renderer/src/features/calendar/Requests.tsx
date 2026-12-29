import { EyeOff, Inbox, Mail, TriangleAlert } from 'lucide-react'
import { useMemo } from 'react'
import { Tick } from '@/components/Tick'
import type { MailInvite } from '@/api/mail'
import { Popover } from '@/components/Popover'
import { useNow } from '@/hooks/useNow'
import { usePhone } from '@/hooks/useNarrow'
import { td } from '@/lib/i18n'
import { dayLeaf, dayOf, repeatText, whenText } from '@/lib/invite'
import { formatAddress } from '@/lib/mail'
import { requestsOf } from '@/lib/today'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { usePanels } from '@/store/calendarPanels'
import { AnswerNotes, Answers, type InviteState } from '../mail/InviteCard'
import { forgetInvite, recentInvites } from '../mail/invites'
import { useMailData } from '../mail/pages/kit'

/**
 * The button with the invitations that still want an answer. They come from the mail: a calendar
 * does not tell what somebody has to answer, and the answer goes out as a mail.
 */
export function RequestsButton() {
  const hasMail = useStore((s) => s.mail.boxes.length > 0)
  const { data, error, reload } = useMailData(
    () => (hasMail ? recentInvites() : Promise.resolve([])),
    String(hasMail),
  )
  const hidden = usePanels((s) => s.hidden)
  const now = useNow()
  const requests = useMemo(
    () => requestsOf(data ?? [], now).filter((i) => !hidden.includes(i.message_id)),
    [data, now, hidden],
  )
  const n = requests.length
  return (
    <Popover
      label="Requests"
      className="cal-requests"
      trigger={(p) => (
        <button
          type="button"
          className="icon-btn"
          aria-label={n === 0 ? 'Requests' : n === 1 ? '1 open request' : `${n} open requests`}
          title="Requests"
          {...p}
        >
          <Inbox size={18} aria-hidden="true" />
          {n > 0 && (
            <span className="count" aria-hidden="true">
              {n}
            </span>
          )}
        </button>
      )}
    >
      {(close) => (
        <>
          <h2>Requests {n > 0 && <span aria-hidden="true">{n}</span>}</h2>
          {n > 0 ? (
            <ul>
              {requests.map((i) => (
                <Request key={i.message_id} invite={i} reload={reload} close={close} />
              ))}
            </ul>
          ) : (
            <Nothing
              hasMail={hasMail}
              waiting={!data}
              error={error}
              reload={reload}
              close={close}
            />
          )}
        </>
      )}
    </Popover>
  )
}

function Nothing(props: {
  hasMail: boolean
  waiting: boolean
  error: string | null
  reload: () => void
  close: () => void
}) {
  const { hasMail, waiting, error, reload, close } = props
  if (error)
    return (
      <p>
        {error}{' '}
        <button type="button" className="link-btn" onClick={reload}>
          Try again
        </button>
      </p>
    )
  if (!hasMail)
    return (
      <p>
        Invitations in your mail show up here, so that you can answer them.{' '}
        {!isWebVersion && (
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              close()
              useStore.getState().openDialog({ type: 'mail-add' })
            }}
          >
            Add mailbox
          </button>
        )}
      </p>
    )
  if (waiting) return <span className="spinner" role="status" aria-label="Loading" />
  return <p>Nothing waits for your answer. New invitations in your mail show up here.</p>
}

function Request(props: { invite: MailInvite; reload: () => void; close: () => void }) {
  const { invite: i, reload, close } = props
  const phone = usePhone()
  const leaf = dayLeaf(i)
  const title = i.title || 'Without a title'
  const again = (): void => {
    forgetInvite(i.message_id)
    reload()
  }
  const state: InviteState = {
    ...{ invite: i, problem: null, offline: false, put: reload },
    load: async () => again(),
  }
  const show = (): void => {
    const day = i.day ? dayOf(i.day) : i.start
    if (day) useCalendar.getState().go(day)
    // On a phone the list lies over the calendar.
    if (phone) close()
  }
  const hide = (): void => {
    const put = usePanels.getState().hide
    put(i.message_id, true)
    useStore
      .getState()
      .showToast('Hidden without an answer', { undo: () => put(i.message_id, false) })
  }
  return (
    <li className="cal-request">
      <button type="button" title="Show this day in the calendar" onClick={show}>
        {leaf && (
          <span className="cal-tile" aria-hidden="true">
            <small>{leaf.month}</small>
            <b>{leaf.day}</b>
          </span>
        )}
        <span>
          <b dir="auto">{title}</b>
          <span>{whenText(i) || 'It does not say when.'}</span>
          {i.repeats && <span>{repeatText(i.repeats)}</span>}
          {i.organizer && <bdi className="truncate">{formatAddress(i.organizer)}</bdi>}
        </span>
      </button>
      {i.warning && (
        <p className="warn" role="note">
          <TriangleAlert size={14} aria-hidden="true" /> <span>{td(i.warning)}</span>
        </p>
      )}
      <AnswerNotes i={i} />
      <div className="cal-request-row">
        <Answers i={i} state={state} />
        <button
          type="button"
          className="icon-btn"
          aria-label="Open the mail"
          title="Open the mail"
          onClick={() => {
            close()
            useStore.getState().openMessageMail(i.message_id)
          }}
        >
          <Mail size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Hide without an answer"
          title="Hide without an answer"
          onClick={hide}
        >
          <EyeOff size={16} aria-hidden="true" />
          <Tick />
        </button>
      </div>
    </li>
  )
}
