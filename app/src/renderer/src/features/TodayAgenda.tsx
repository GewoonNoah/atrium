import {
  AlarmClock,
  BellPlus,
  BellRing,
  CalendarDays,
  CalendarPlus,
  Check,
  ExternalLink,
  SendHorizontal,
  TriangleAlert,
  Video,
} from 'lucide-react'
import { getClient } from '@/api/session'
import type { CalendarItem } from '@/api/calendar'
import type { Reminder, Scheduled } from '@/api/types'
import { Avatar } from '@/components/Avatar'
import { useNow } from '@/hooks/useNow'
import { bridgeError } from '@/lib/ai'
import { canOpenEvent, openEvent } from '@/lib/calendar'
import { displayName } from '@/lib/files'
import { td } from '@/lib/i18n'
import { oneLineText } from '@/lib/oneLine'
import { formatAddress } from '@/lib/mail'
import { colorOfEvent } from '@/lib/eventColor'
import { dayDiff, formatClock, formatMoment } from '@/lib/time'
import type { Agenda, Appointment, DayItem, Said } from '@/lib/today'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { MergedMark, useCalendarNames } from './calendar/merge'
import { conversationKeyOfChat } from '@/store/selectors'
import { attempt, Line, LineTool, MailLine, Section } from './mail/pages/kit'
import { PlannedLine } from './mail/pages/lines'

/** The day from morning to evening, from every chat and mailbox. */
export function DayAgenda({ items }: { items: DayItem[] }) {
  if (items.length === 0) return null
  return (
    <Section title="Your day" id="today-agenda">
      <DayLines items={items} />
    </Section>
  )
}

export function ComingDays({ days }: { days: Agenda['coming'] }) {
  const now = useNow()
  if (days.length === 0) return null
  return (
    <Section
      title="Coming days"
      action={
        <button
          className="link-btn"
          onClick={() => useStore.getState().openDialog({ type: 'reminders' })}
        >
          All reminders
        </button>
      }
    >
      {days.map(({ day, items }) => (
        <div key={day} className="today-day">
          <h3>{dayName(day, now)}</h3>
          <DayLines items={items} />
        </div>
      ))}
    </Section>
  )
}

const long = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
const dayName = (day: number, now: number): string =>
  dayDiff(day, now) === -1 ? 'Tomorrow' : long.format(day)

function DayLines({ items }: { items: DayItem[] }) {
  return (
    <ul className="mail-lines today-lines">
      {items.map((item) => (
        <DayLine key={item.id} item={item} />
      ))}
    </ul>
  )
}

function DayLine({ item }: { item: DayItem }) {
  const at = formatClock(item.at)
  switch (item.type) {
    case 'reminder':
      return <ReminderLine r={item.reminder} />
    case 'message':
      return <PlannedChat m={item.message} />
    case 'planned':
      return <PlannedLine p={item.mail} at={at} />
    case 'mail':
      return <MailLine m={item.mail} at={at} />
    case 'event':
      return <EventLine e={item.event} />
    case 'calendar':
      return <CalendarLine e={item.item} />
    case 'said':
      return <SaidLine s={item.said} />
    case 'chat':
      return (
        <Line
          at={at}
          mark={
            <Avatar
              name={item.chat.title}
              seed={item.chat.chatIds[0] ?? item.chat.key}
              url={item.chat.avatarUrl}
              size={34}
              networks={item.chat.networks}
            />
          }
          title={<bdi>{displayName(item.chat.title)}</bdi>}
          sub={`Comes back · ${oneLineText(item.chat.lastMessage?.text ?? '')}`}
          onOpen={() => useStore.getState().openConversation(item.chat.key)}
        />
      )
  }
}

function ReminderLine({ r }: { r: Reminder }) {
  const chat = useStore((s) => s.chats[r.chat_id]?.title)
  const now = useNow()
  const late = r.at < now
  const done = async (): Promise<void> => {
    await getClient().removeReminder(r.id)
    useStore.setState((s) => {
      const { [r.id]: _gone, ...rest } = s.reminders
      return { reminders: rest }
    })
  }
  const name = displayName(r.chat_title ?? chat ?? '')
  return (
    <Line
      at={formatClock(r.at)}
      mark={
        <span className={`mail-mark${late ? ' warn' : ''}`} aria-hidden="true">
          <BellRing size={17} />
        </span>
      }
      title={r.note || r.text || 'The chat'}
      sub={late ? `${name} · since ${formatMoment(r.at, now)}` : name}
      onOpen={() => void useStore.getState().openReminder(r)}
    >
      <LineTool icon={Check} label="Done" onClick={() => attempt(done(), 'Reminder removed')} />
    </Line>
  )
}

export function PlannedChat({ m }: { m: Scheduled }) {
  const chat = useStore((s) => s.chats[m.chat_id]?.title)
  const { openDialog, openChat } = useStore.getState()
  return (
    <Line
      at={formatClock(m.send_at)}
      mark={
        <span className={`mail-mark${m.error ? ' warn' : ''}`} aria-hidden="true">
          {m.error ? <TriangleAlert size={17} /> : <SendHorizontal size={17} />}
        </span>
      }
      title={displayName(chat ?? '') || 'Chat'}
      sub={m.error ? `${td(m.error)} · ${m.text}` : `Goes out · ${m.text}`}
      warn={!!m.error}
      onOpen={() => openChat(m.chat_id)}
    >
      <LineTool
        icon={AlarmClock}
        label="Another time"
        onClick={() => openDialog({ type: 'reschedule', id: m.id })}
      />
      <LineTool
        icon={SendHorizontal}
        label="Send now"
        onClick={() => attempt(getClient().sendScheduled(m.id), 'Sent')}
      />
    </Line>
  )
}

function EventLine({ e: { at, end, allDay, invite: i } }: { e: Appointment }) {
  const now = useNow()
  const busy = !allDay && at <= now
  const until = end ? (busy ? `Now, until ${formatClock(end)}` : `Until ${formatClock(end)}`) : ''
  const unanswered = i.can_answer && !i.answer && (i.kind === 'invitation' || i.kind === 'change')
  const about = [
    unanswered ? 'Not answered yet' : '',
    until,
    i.place ?? '',
    i.organizer ? formatAddress(i.organizer) : '',
  ]
  return (
    <Line
      at={allDay ? 'All day' : formatClock(at)}
      mark={
        <span className={`mail-mark${busy ? ' now' : ''}`} aria-hidden="true">
          <CalendarDays size={17} />
        </span>
      }
      title={i.title || 'Without a title'}
      sub={about.filter(Boolean).join(' · ')}
      box={i.mailbox_id}
      onOpen={() => useStore.getState().openMessageMail(i.message_id)}
    >
      {i.link && (
        <a
          className="icon-btn small"
          href={i.link}
          target="_blank"
          rel="noreferrer noopener"
          title={i.link}
          aria-label={`Open ${i.host}`}
        >
          <ExternalLink size={16} aria-hidden="true" />
        </a>
      )}
    </Line>
  )
}

/** An event of one of your calendars. */
function CalendarLine({ e }: { e: CalendarItem }) {
  const now = useNow()
  const calendar = useCalendar((s) => s.overview?.calendars.find((c) => c.id === e.calendar_id))
  const color = useStore((s) => colorOfEvent(e, calendar, s.prefs.calendarColors))
  const names = useCalendarNames()
  const busy = !e.day && e.start <= now
  const until =
    !e.day && e.end > e.start
      ? busy
        ? `Now, until ${formatClock(e.end)}`
        : `Until ${formatClock(e.end)}`
      : ''
  return (
    <Line
      at={e.day ? 'All day' : formatClock(e.start)}
      mark={
        <span className={`mail-mark${busy ? ' now' : ''}`} style={{ color }} aria-hidden="true">
          <CalendarDays size={17} />
        </span>
      }
      title={
        <>
          <bdi>{e.title || 'Without a title'}</bdi> <MergedMark event={e} size={12} />
        </>
      }
      sub={[until, e.place, names(e)].filter(Boolean).join(' · ')}
      onOpen={() => useStore.getState().openDialog({ type: 'calendar-event', event: e })}
    >
      {e.link && (
        <a
          className="icon-btn small"
          href={e.link}
          target="_blank"
          rel="noreferrer noopener"
          title={e.link}
          aria-label="Join the meeting"
        >
          <Video size={16} aria-hidden="true" />
        </a>
      )}
    </Line>
  )
}

/** A moment that somebody named in a chat. It was found in the text, so the text is there too. */
function SaidLine({ s: { at, message: m, text } }: { s: Said }) {
  const key = useStore((s) => conversationKeyOfChat(s, m.chat_id))
  const chat = useStore((s) => s.chats[m.chat_id])
  const { openMessage, openDialog, showToast } = useStore.getState()
  const name = displayName(chat?.title || m.sender.name)
  const who = m.sender.is_me ? 'You' : displayName(m.sender.name)
  const add = (): void =>
    void openEvent(
      { title: text, notes: `${name}: ${m.text}`, start: at },
      { type: 'chat', id: m.id, chat_id: m.chat_id },
    ).catch((e: unknown) =>
      showToast(bridgeError(e, 'Could not open your calendar'), { tone: 'error' }),
    )
  return (
    <Line
      at={formatClock(at)}
      mark={
        <Avatar
          name={name}
          seed={chat?.contact_id ?? key ?? m.chat_id}
          url={chat?.avatar_url}
          size={34}
          networks={[m.network]}
        />
      }
      title={<bdi>{name}</bdi>}
      sub={
        <>
          {who}: <q dir="auto">{text}</q>
        </>
      }
      onOpen={() => void openMessage(m)}
    >
      {canOpenEvent() && (
        <LineTool icon={CalendarPlus} label="Put in your calendar" onClick={add} />
      )}
      <LineTool
        icon={BellPlus}
        label="Remind me"
        onClick={() => openDialog({ type: 'remind', message: m })}
      />
    </Line>
  )
}
