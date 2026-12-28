import type { MailInvite, MailMessage, PlannedMail } from '@/api/mail'
import type { CalendarItem } from '@/api/calendar'
import type { Message, Reminder, Scheduled } from '@/api/types'
import { sameKey, spanOf } from './agenda'
import { factsIn } from './facts'
import { dayOf, isOver } from './invite'
import { waitsForAnswer, type Conversation, type SentLast } from './merge'
import { dayDiff, startOfDay } from './time'

const DAY = 86_400_000
/** What has been waiting longer than this is no news of today. */
export const WAITING_DAYS = 14
/** How far ahead the page looks. */
export const COMING_DAYS = 7

export interface TodayChats {
  /** People who wrote last and wait for an answer, the newest first. */
  waiting: Conversation[]
  /** Groups in which somebody named the user. */
  mentioned: Conversation[]
  /** Other groups with something new. */
  groups: Conversation[]
  /** People who were asked something before today and did not answer. */
  asked: Conversation[]
  /** Messages that did not go out. */
  failed: Scheduled[]
}

/** What the chats have to say today. `shown` is what is in the inbox, `sent` see `waitsForAnswer`. */
export function todayOf(
  data: { shown: Conversation[]; scheduled: Scheduled[]; sent?: SentLast },
  now: number,
): TodayChats {
  const open = data.shown.filter((c) => !c.muted && !c.blocked)
  const last = (c: Conversation): number => c.lastMessage?.timestamp ?? 0
  const recent = open.filter((c) => c.kind === 'dm' && last(c) > now - WAITING_DAYS * DAY)
  const newest = (a: Conversation, b: Conversation): number => last(b) - last(a)
  const groups = open.filter((c) => c.kind !== 'dm')
  return {
    waiting: recent.filter((c) => waitsForAnswer(c, data.sent)).sort(newest),
    mentioned: groups.filter((c) => c.mentions > 0),
    groups: groups
      .filter((c) => c.unread > 0 && c.mentions === 0)
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt),
    asked: recent
      .filter(
        (c) =>
          c.lastMessage?.is_me &&
          last(c) < startOfDay(now) &&
          /\?[\s\p{P}\p{Extended_Pictographic}]*$/u.test(c.lastMessage.text),
      )
      .sort(newest),
    failed: data.scheduled.filter((m) => m.error).sort((a, b) => a.send_at - b.send_at),
  }
}

export const nothingIn = (t: TodayChats): boolean =>
  t.waiting.length + t.mentioned.length + t.groups.length + t.failed.length === 0

/** An event of an invitation, on one day. */
export interface Appointment {
  at: number
  end?: number
  allDay: boolean
  invite: MailInvite
}

/** A moment that somebody named in a chat: "tomorrow at 15:00". */
export interface Said {
  at: number
  message: Message
  /** The line that it is in. */
  text: string
}

export type DayItem = { id: string; at: number } & (
  | { type: 'reminder'; reminder: Reminder }
  | { type: 'message'; message: Scheduled }
  | { type: 'chat'; chat: Conversation }
  | { type: 'planned'; mail: PlannedMail }
  | { type: 'mail'; mail: MailMessage }
  | { type: 'event'; event: Appointment }
  | { type: 'calendar'; item: CalendarItem }
  | { type: 'said'; said: Said }
)

export interface Agenda {
  today: DayItem[]
  /** The days after today that have something. */
  coming: { day: number; items: DayItem[] }[]
}

/** Everything with a time, in the order of the day. What is overdue comes with today. */
export function agendaOf(
  data: {
    reminders: readonly Reminder[]
    scheduled: readonly Scheduled[]
    later: readonly Conversation[]
    planned: readonly PlannedMail[]
    snoozed: readonly MailMessage[]
    events: readonly Appointment[]
    said: readonly Said[]
    /** What is in the calendars that show. */
    calendar?: readonly CalendarItem[]
  },
  now: number,
): Agenda {
  const calendar = (data.calendar ?? []).filter((e) => {
    const [start, end] = spanOf(e)
    return Math.max(end, start + 1) > now
  })
  const known = new Set(calendar.map((e) => sameKey(e.title, spanOf(e)[0])))
  const reminded = new Set(data.reminders.map((r) => r.message_id))
  const items: DayItem[] = [
    ...data.reminders.map((r) => ({
      type: 'reminder' as const,
      id: `r:${r.id}`,
      at: r.at,
      reminder: r,
    })),
    ...data.scheduled
      .filter((m) => !m.error)
      .map((m) => ({ type: 'message' as const, id: `m:${m.id}`, at: m.send_at, message: m })),
    ...data.later.flatMap((c) =>
      c.snoozedUntil === null
        ? []
        : { type: 'chat' as const, id: `c:${c.key}`, at: c.snoozedUntil, chat: c },
    ),
    ...data.planned
      .filter((p) => p.state === 'waiting')
      .map((p) => ({ type: 'planned' as const, id: `p:${p.id}`, at: p.send_at, mail: p })),
    ...data.snoozed.map((m) => ({
      type: 'mail' as const,
      id: `s:${m.id}`,
      at: m.snoozed_until ?? now,
      mail: m,
    })),
    ...calendar.map((e) => ({
      type: 'calendar' as const,
      id: `k:${e.id}`,
      at: Math.max(spanOf(e)[0], startOfDay(now)),
      item: e,
    })),
    // An invitation that is in the calendar as well shows once.
    ...data.events
      .filter((e) => !known.has(sameKey(e.invite.title, e.at)))
      .map((e) => ({
        type: 'event' as const,
        id: `e:${e.invite.message_id}:${e.at}`,
        at: e.at,
        event: e,
      })),
    ...data.said
      .filter((s) => !reminded.has(s.message.id))
      .map((s) => ({ type: 'said' as const, id: `t:${s.message.id}:${s.at}`, at: s.at, said: s })),
  ].sort((a, b) => a.at - b.at)

  const out: Agenda = { today: [], coming: [] }
  for (const item of items) {
    const ahead = -dayDiff(item.at, now)
    if (ahead <= 0) out.today.push(item)
    else if (ahead <= COMING_DAYS) {
      const day = startOfDay(item.at)
      const last = out.coming.at(-1)
      if (last?.day === day) last.items.push(item)
      else out.coming.push({ day, items: [item] })
    }
  }
  return out
}

/** Moments ahead that people named in these messages; one that is said twice counts once. */
export function saidIn(messages: readonly Message[], now: number): Said[] {
  const found = new Map<string, Said>()
  for (const m of [...messages].sort((a, b) => b.timestamp - a.timestamp)) {
    if (m.deleted) continue
    for (const fact of factsIn(m.text, m.timestamp, now)) {
      // A day alone says too little to be a line in the day.
      if (fact.type !== 'when' || fact.day || fact.at <= now) continue
      const key = `${m.chat_id}:${fact.at}`
      if (found.has(key)) continue
      const start = m.text.lastIndexOf('\n', fact.start) + 1
      const end = m.text.indexOf('\n', fact.end)
      const text = m.text.slice(start, end < 0 ? undefined : end).trim()
      found.set(key, { at: fact.at, message: m, text })
    }
  }
  return [...found.values()]
}

const WEEK = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
/** Counts days without the hour that a change of the clock adds or takes. */
const dayNumber = (at: number): number => {
  const d = new Date(at)
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY)
}
/** Weeks start on Monday; 1 January 1970 was a Thursday. */
const weekNumber = (at: number): number => Math.floor((dayNumber(at) + 3) / 7)

/** When an event is, in the days from `now`. One that repeats in a way of its own is left out. */
function timesOf(i: MailInvite, now: number): Omit<Appointment, 'invite'>[] {
  const today = startOfDay(now)
  const until = new Date(today).setDate(new Date(today).getDate() + COMING_DAYS + 1)
  const r = i.repeats
  if (i.day) {
    const first = dayOf(i.day)
    const last = dayOf(i.last_day || i.day)
    if (r || last < today || first >= until) return []
    return [{ at: Math.max(first, today), allDay: true }]
  }
  if (!i.start) return []
  const length = i.end ? i.end - i.start : 0
  const fits = (at: number): boolean => (length ? at + length > now : at >= now) && at < until
  const time = (at: number) => ({ at, end: length ? at + length : undefined, allDay: false })
  if (!r) return fits(i.start) ? [time(i.start)] : []
  // The core does not tell which times were taken out, and a wrong one is worse than none.
  if ((r.every !== 'day' && r.every !== 'week') || r.except) return []
  const every = Math.max(1, r.interval)
  const start = new Date(i.start)
  const days = r.days?.length ? r.days : [WEEK[start.getDay()]]
  const isOn = (at: number): boolean =>
    r.every === 'day'
      ? (dayNumber(at) - dayNumber(i.start!)) % every === 0
      : (weekNumber(at) - weekNumber(i.start!)) % every === 0 &&
        days.includes(WEEK[new Date(at).getDay()])
  /** The same time of the day, some days after the first one. */
  const later = (n: number): number => {
    const day = new Date(start)
    day.setDate(day.getDate() + n)
    return day.getTime()
  }
  const first = Math.max(0, dayNumber(today) - dayNumber(i.start))
  // An event that stops after a number of times is counted from its start.
  let left = r.count || Infinity
  if (r.count) for (let n = 0; n < first && left > 0; n += 1) if (isOn(later(n))) left -= 1
  const out: Omit<Appointment, 'invite'>[] = []
  for (let n = first; left > 0; n += 1) {
    const at = later(n)
    if (at >= until || (r.until && startOfDay(at) > dayOf(r.until))) break
    if (!isOn(at)) continue
    left -= 1
    if (fits(at)) out.push(time(at))
  }
  return out
}

const OFF = /^(?:cancell?ed|geannuleerd|abgesagt|annulé|cancelad[oa]):\s*/i

/**
 * The invitations that still count, from the newest mail to the oldest: a later mail about the same
 * event wins, and one that is off is left out. `known` gets the times that were seen.
 */
function* standing(
  invites: readonly MailInvite[],
  known: Set<string>,
): Generator<{ i: MailInvite; event: string; own: string }> {
  const changed = new Set<string>()
  for (const i of invites) {
    if (i.kind === 'answer' || i.kind === 'proposal') continue
    const event = `${i.title.replace(OFF, '')}\n${i.organizer?.email.toLowerCase() ?? ''}`
    const own = `${event}\n${i.start || i.day}`
    if (changed.has(event) || known.has(own)) continue
    known.add(own)
    if (i.kind === 'cancelled') {
      // A series that is off has its first time here, which is not the one of this week.
      if (i.repeats && !i.one_of_series) changed.add(event)
      continue
    }
    if (i.kind === 'change' && !i.one_of_series) changed.add(event)
    yield { i, event, own }
  }
}

/** The events of these invitations, the newest mail first, without what the user said no to. */
export function appointmentsOf(invites: readonly MailInvite[], now: number): Appointment[] {
  const out: Appointment[] = []
  const known = new Set<string>()
  const moved = new Set<string>()
  for (const { i, event, own } of standing(invites, known)) {
    // Where one time of a series was before is not known, so the series is quiet in that week.
    if (i.one_of_series && i.start) moved.add(`${event}\n${weekNumber(i.start)}`)
    if (i.answer?.said === 'no' && !i.answer.older) continue
    for (const time of timesOf(i, now)) {
      const place = `${event}\n${time.at}`
      if (place !== own && known.has(place)) continue
      if (i.repeats?.every === 'week' && moved.has(`${event}\n${weekNumber(time.at)}`)) continue
      known.add(place)
      out.push({ ...time, invite: i })
    }
  }
  return out
}

/** The invitations that still want an answer, what is first on top. */
export function requestsOf(invites: readonly MailInvite[], now: number): MailInvite[] {
  const asks = (i: MailInvite): boolean =>
    i.can_answer &&
    (i.kind === 'invitation' || i.kind === 'change') &&
    // It may not have been sent, or it was about how the event was before.
    (!i.answer || !!i.answer.older || i.answer.state === 'unsure') &&
    !isOver(i, now)
  const when = (i: MailInvite): number => (i.day ? dayOf(i.day) : (i.start ?? Infinity))
  return [...standing(invites, new Set())]
    .map(({ i }) => i)
    .filter(asks)
    .sort((a, b) => (when(a) < when(b) ? -1 : when(a) > when(b) ? 1 : 0))
}

/** Missed calls that nobody dealt with, the newest of each chat with how many there were. */
export function missedOf(
  calls: readonly Message[],
  /** When the user last wrote in a chat, or 0. */
  answered: (chatId: string) => number,
  since: number,
): { call: Message; count: number }[] {
  const chats = new Map<string, { call: Message; count: number }>()
  for (const call of calls) {
    if (call.timestamp < since || answered(call.chat_id) > call.timestamp) continue
    const known = chats.get(call.chat_id)
    if (known) known.count += 1
    else chats.set(call.chat_id, { call, count: 1 })
  }
  return [...chats.values()]
}
