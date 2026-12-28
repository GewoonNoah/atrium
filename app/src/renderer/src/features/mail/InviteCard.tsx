import {
  CalendarPlus,
  Download,
  Link,
  MapPin,
  Repeat,
  TriangleAlert,
  UserRound,
} from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { ApiError } from '@/api/client'
import { getClient } from '@/api/session'
import type { MailAnswer, MailBody, MailInvite } from '@/api/mail'
import { useNow } from '@/hooks/useNow'
import { bridgeError } from '@/lib/ai'
import { td, uiLanguage } from '@/lib/i18n'
import {
  ANSWERS,
  answerLabel,
  calendarEvent,
  dayLeaf,
  isOver,
  kindText,
  repeatText,
  whenText,
} from '@/lib/invite'
import { formatAddress } from '@/lib/mail'
import { useStore } from '@/store'
import { errorMessage } from '../dialogs/kit'
import { forgetInvite, keepInvite } from './invites'
import { saveMailFile } from './openFile'
import { canOpenEvent, openEvent } from '@/lib/calendar'

const isCalendar = (a: { type: string; name: string }): boolean =>
  a.type === 'text/calendar' || a.type === 'application/ics' || /\.ics$/i.test(a.name)

interface Found {
  invite: MailInvite | null
  problem: string | null
  /** Trying again can help: the mailbox was offline. */
  offline: boolean
}

const NOTHING: Found = { invite: null, problem: null, offline: false }

export interface InviteState extends Found {
  load: () => Promise<void>
  put: (invite: MailInvite) => void
}

/** The invitation in the open mail. A mail without a calendar file asks nothing. */
export function useInvite(body: MailBody | undefined): InviteState {
  const [found, setFound] = useState<Found>(NOTHING)
  const id = body?.attachments?.some(isCalendar) ? body.id : null
  const load = useCallback(async (): Promise<void> => {
    if (!id) return
    try {
      setFound({ ...NOTHING, invite: await getClient().mail.invite(id) })
    } catch (error) {
      const offline = !(error instanceof ApiError) || error.code === 'offline'
      setFound({ ...NOTHING, problem: errorMessage(error), offline })
    }
  }, [id])
  useEffect(() => {
    void load()
  }, [load])
  return { ...found, load, put: (invite) => setFound({ ...NOTHING, invite }) }
}

/** An invitation above the text of the mail. Everything in it was written by the sender. */
export function InviteCard({ state }: { state: InviteState }) {
  const now = useNow()
  const { invite: i, problem, offline, load } = state
  if (problem)
    return (
      <p className="mail-quiet">
        <span>{problem}</span>
        {offline && (
          <button className="link-btn" onClick={() => void load()}>
            Try again
          </button>
        )}
      </p>
    )
  if (!i) return null
  const leaf = dayLeaf(i)
  const when = whenText(i)
  const off = i.kind === 'cancelled'
  const asks = i.kind === 'invitation' || i.kind === 'change'
  return (
    <section className={`mail-invite${off ? ' off' : ''}`} aria-label={kindText(i)}>
      {leaf && (
        <div className="mail-invite-leaf" aria-hidden="true">
          <span>{leaf.month}</span>
          <b>{leaf.day}</b>
        </div>
      )}
      <div className="mail-invite-main">
        <span className="mail-invite-kind">
          {kindText(i)}
          {!off && isOver(i, now) && <i>This is over</i>}
        </span>
        <h3 dir="auto">{i.title || 'Without a title'}</h3>
        <p className="mail-invite-when">{when || 'It does not say when.'}</p>
        {i.unknown_zone && (
          <p className="mail-invite-note">
            {`Atrium does not know the time zone “${i.unknown_zone}”. This is the time as it was written.`}
          </p>
        )}
        {i.repeats && (
          <p>
            <Repeat size={14} aria-hidden="true" /> <span>{repeatText(i.repeats)}</span>
          </p>
        )}
        {i.one_of_series && (
          <p>
            <Repeat size={14} aria-hidden="true" />
            <span>This is about one time of an event that repeats.</span>
          </p>
        )}
        {i.place && (
          <p>
            <MapPin size={14} aria-hidden="true" /> <span dir="auto">{i.place}</span>
          </p>
        )}
        {i.link && (
          <p>
            <Link size={14} aria-hidden="true" />
            <a href={i.link} target="_blank" rel="noreferrer noopener" title={i.link}>
              {i.host}
            </a>
          </p>
        )}
        {i.organizer && (
          <p>
            <UserRound size={14} aria-hidden="true" />
            <span dir="auto">
              {(i.guests ?? 0) > 1
                ? `${formatAddress(i.organizer)}, with ${i.guests} guests`
                : formatAddress(i.organizer)}
            </span>
          </p>
        )}
        {i.warning && (
          <p className="mail-invite-warn" role="note">
            <TriangleAlert size={14} aria-hidden="true" /> <span>{td(i.warning)}</span>
          </p>
        )}
        <div className="mail-invite-row">
          {asks && i.can_answer && <Answers i={i} state={state} />}
          <Keep i={i} />
        </div>
        {asks && <AnswerNotes i={i} />}
        {off && (
          <p className="mail-invite-note">Did you put it in your calendar? Then remove it there.</p>
        )}
      </div>
    </section>
  )
}

/** What was answered to this version of the event. */
const givenTo = (i: MailInvite): MailInvite['answer'] =>
  i.answer && !i.answer.older ? i.answer : undefined

/** How long an answer waits for its second press. */
const SURE_FOR = 5000

/** Yes, maybe and no. The first press asks whether it is sure in the button itself, the second sends. */
export function Answers({ i, state }: { i: MailInvite; state: InviteState }) {
  const given = givenTo(i)
  const [asked, setAsked] = useState<MailAnswer | null>(null)
  const [busy, setBusy] = useState<MailAnswer | null>(null)
  useEffect(() => {
    if (!asked) return
    const timer = setTimeout(() => setAsked(null), SURE_FOR)
    return () => clearTimeout(timer)
  }, [asked])

  const press = (said: MailAnswer): void => {
    // The same answer does not go out twice.
    if (busy || (given?.said === said && given.state !== 'unsure')) return
    if (asked !== said) return setAsked(said)
    setAsked(null)
    setBusy(said)
    void sendAnswer(i, said, state).finally(() => setBusy(null))
  }
  return (
    <div className="mail-invite-row mail-answers" role="group" aria-label="Your answer">
      {ANSWERS.map((a) => {
        const on = given?.said === a.said
        const sure = asked === a.said
        return (
          <button
            key={a.said}
            type="button"
            className={`btn${on || sure || busy === a.said ? ' primary' : ''}`}
            aria-pressed={on}
            aria-busy={busy === a.said}
            aria-disabled={!!busy}
            title={sure ? whereTo(i) : undefined}
            onClick={() => press(a.said)}
          >
            {/* Both texts keep their room, so that the button stays as wide as it is. */}
            <span className={sure ? 'off' : undefined} aria-hidden={sure}>
              {a.label}
            </span>
            <span className={sure ? undefined : 'off'} aria-hidden={!sure}>
              Sure?
            </span>
          </button>
        )
      })}
      <span className="sr-only" role="status">
        {asked && `Press again to send “${answerLabel(asked)}”`}
      </span>
    </div>
  )
}

export function AnswerNotes({ i }: { i: MailInvite }) {
  const given = givenTo(i)
  return (
    <>
      {!i.can_answer && i.why_not && <p className="mail-invite-note">{td(i.why_not)}</p>}
      {given?.state === 'unsure' && (
        <p className="mail-invite-warn" role="status">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>
            {`Your answer “${answerLabel(given.said)}” may have been sent, but that is not sure. Look in your sent mail before you send it again.`}
          </span>
        </p>
      )}
      {given?.state === 'sent' && (
        <p className="mail-invite-note" role="status">
          {`You answered “${answerLabel(given.said)}”. It went to the organiser.`}
        </p>
      )}
      {i.answer?.older && (
        <p className="mail-invite-note">
          {`You answered “${answerLabel(i.answer.said)}” before it changed. The organiser may want a new answer.`}
        </p>
      )}
    </>
  )
}

/** To whom the answer goes, and from which address. */
const whereTo = (i: MailInvite): string =>
  `Atrium sends a mail with this answer to ${i.organizer ? formatAddress(i.organizer) : ''}, from ${i.from ?? ''}. Other guests do not get it.`

async function sendAnswer(i: MailInvite, said: MailAnswer, state: InviteState): Promise<void> {
  const { showToast } = useStore.getState()
  const again = i.answer?.state === 'unsure' && !i.answer.older && i.answer.said === said
  try {
    const answered = await getClient().mail.answerInvite(i.message_id, said, uiLanguage, again)
    keepInvite(answered)
    state.put(answered)
    showToast('Your answer was sent')
  } catch (error) {
    forgetInvite(i.message_id)
    void state.load()
    showToast(errorMessage(error), { tone: 'error' })
  }
}

function Keep({ i }: { i: MailInvite }) {
  const save = (): void =>
    void saveMailFile(i.message_id, { part: i.part, name: 'invite.ics', type: 'text/calendar' })
  const event = canOpenEvent() ? calendarEvent(i) : null
  if (i.kind === 'answer' || i.kind === 'proposal' || i.kind === 'cancelled') return null
  const add = (): void => {
    if (!event) return save()
    openEvent(event).catch((e: unknown) =>
      useStore.getState().showToast(bridgeError(e, 'Could not open your calendar'), {
        tone: 'error',
        action: { label: 'Download', run: save },
      }),
    )
  }
  return (
    <>
      <button
        className="btn"
        title={event ? undefined : 'Downloads a file that you open with your calendar'}
        onClick={add}
      >
        <CalendarPlus size={15} aria-hidden="true" /> Add to calendar
      </button>
      {event && (
        <button
          className="icon-btn small"
          aria-label="Download the calendar file"
          title="Download the calendar file"
          onClick={save}
        >
          <Download size={15} />
        </button>
      )}
    </>
  )
}
