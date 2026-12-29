import type { Calendar, CalendarAccount, CalendarAnswer, CalendarItem } from '@/api/calendar'
import { formatClock } from './time'

/** Who is in an event, and what else it says, in words. */

const ADDRESS = /[^\s·]+@[^\s·]+/

/** The addresses of the person: of their calendars and their mailboxes. */
export function ownAddresses(
  accounts: readonly CalendarAccount[],
  calendars: readonly Calendar[],
  boxes: readonly { email: string }[],
): Set<string> {
  const all = [
    ...accounts.map((a) => a.email),
    // "Google · me@example.com"
    ...calendars.map((c) => ADDRESS.exec(c.group ?? '')?.[0]),
    ...boxes.map((b) => b.email),
  ]
  return new Set(all.flatMap((a) => (a ? [a.toLowerCase()] : [])))
}

export const isOwn = (own: ReadonlySet<string>, email: string | undefined): boolean =>
  !!email && own.has(email.toLowerCase())

/** What the person answered; null when they are no guest of somebody else, or nobody can tell. */
export function ownAnswer(e: CalendarItem, own: ReadonlySet<string>): CalendarAnswer | '' | null {
  const me = e.people?.find((p) => isOwn(own, p.email))
  if (me?.organizer) return null
  if (e.answer) return e.answer
  return me ? (me.answer ?? (e.answers_hidden ? null : '')) : null
}

/** "2 yes, 1 maybe, 1 no, 1 did not answer". Rooms do not count. */
export function answersText(e: CalendarItem): string {
  const guests = (e.people ?? []).filter((p) => !p.room && !(p.organizer && !p.answer))
  const count = (said: string): number => guests.filter((p) => (p.answer ?? '') === said).length
  const [yes, maybe, no, open] = [count('yes'), count('maybe'), count('no'), count('')]
  // Many calendars do not tell the answers of others.
  if (e.answers_hidden || yes + maybe + no === 0) return ''
  return [
    yes ? `${yes} yes` : '',
    maybe ? `${maybe} maybe` : '',
    no ? `${no} no` : '',
    open ? `${open} without an answer` : '',
  ]
    .filter(Boolean)
    .join(', ')
}

const HOUR = 60
const DAY = 24 * HOUR

/** When an alert goes off. For whole days the minutes count from midnight. */
export function alertText(minutes: number, allDay: boolean): string {
  if (allDay) {
    const days = Math.ceil(minutes / DAY)
    const time = formatClock(new Date(2023, 0, 2, 0, days * DAY - minutes).getTime())
    if (days <= 0) return `On the day at ${time}`
    return days === 1 ? `The day before at ${time}` : `${days} days before at ${time}`
  }
  if (minutes === 0) return 'When it starts'
  if (minutes < 0) return `${-minutes} min after the start`
  if (minutes % DAY === 0) {
    const days = minutes / DAY
    return days === 1 ? '1 day before' : `${days} days before`
  }
  if (minutes % HOUR === 0) {
    const hours = minutes / HOUR
    return hours === 1 ? '1 hour before' : `${hours} hours before`
  }
  return `${minutes} min before`
}
