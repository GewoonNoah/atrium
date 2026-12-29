import type { MailAnswer, MailInvite, MailRepeats } from '@/api/mail'
import type { CalendarEvent } from '@shared/ipc'
import { formatAddress, personName } from './mail'
import { joinNames } from './networks'
import { addDays, formatClock } from './time'

/** The words of an invitation. Times are those of this computer. */

const shortDay = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
})
const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long' })
export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)
/** "Tuesday 7 July 2026"; as one format some versions put a comma in it. */
const longDay = (at: number): string => capital(`${weekday.format(at)} ${shortDay.format(at)}`)
const monthShort = new Intl.DateTimeFormat('en-GB', { month: 'short' })

/** "2026-12-24" as that day here, whatever the time zone. */
export function dayOf(day: string): number {
  const [y = 0, m = 1, d = 1] = day.split('-').map(Number)
  return new Date(y, m - 1, d).getTime()
}

/** When an invitation is, in one line; empty when it does not say. */
export function whenText(i: MailInvite): string {
  if (i.day) {
    const first = longDay(dayOf(i.day))
    if (!i.last_day || i.last_day === i.day) return `${first}, all day`
    return `${first} – ${longDay(dayOf(i.last_day))}`
  }
  if (!i.start) return ''
  const day = longDay(i.start)
  const from = formatClock(i.start)
  if (!i.end) return `${day}, ${from}`
  const last = longDay(i.end)
  if (last === day) return `${day}, ${from} – ${formatClock(i.end)}`
  return `${day}, ${from} – ${last}, ${formatClock(i.end)}`
}

/** The leaf of a calendar beside the title. */
export function dayLeaf(i: MailInvite): { month: string; day: string } | null {
  const at = i.day ? dayOf(i.day) : i.start
  if (!at) return null
  return { month: monthShort.format(at), day: String(new Date(at).getDate()) }
}

export function isOver(i: MailInvite, now: number): boolean {
  if (i.repeats) return !!i.repeats.until && addDays(dayOf(i.repeats.until), 1) < now
  const end = i.last_day ? addDays(dayOf(i.last_day), 1) : (i.end ?? i.start)
  return !!end && end < now
}

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
/** 1 January 2023 was a Sunday. */
const dayName = (code: string): string =>
  weekday.format(new Date(2023, 0, 1 + Math.max(0, DAYS.indexOf(code))))

/** "on the second Tuesday". */
export function monthlyText(r: MailRepeats): string {
  const day = dayName(r.days?.[0] ?? '')
  switch (r.nth) {
    case 1:
      return `on the first ${day}`
    case 2:
      return `on the second ${day}`
    case 3:
      return `on the third ${day}`
    case 4:
      return `on the fourth ${day}`
    case 5:
      return `on the fifth ${day}`
    case -1:
      return `on the last ${day}`
  }
  if (r.month_day === -1) return 'on the last day'
  return r.month_day ? `on day ${r.month_day}` : ''
}

function rhythm(r: MailRepeats): string {
  const n = r.interval
  switch (r.every) {
    case 'day':
      return n > 1 ? `Every ${n} days` : 'Every day'
    case 'week': {
      const days = joinNames((r.days ?? []).map(dayName))
      if (!days) return n > 1 ? `Every ${n} weeks` : 'Every week'
      return n > 1 ? `Every ${n} weeks on ${days}` : `Every week on ${days}`
    }
    case 'month':
      return `${n > 1 ? `Every ${n} months` : 'Every month'} ${monthlyText(r)}`.trim()
    case 'year':
      return n > 1 ? `Every ${n} years` : 'Every year'
    default:
      return 'Repeats at moments of its own'
  }
}

/** "Every week on Tuesday, until 30 March 2027, except 2 times". */
export function repeatText(r: MailRepeats): string {
  const out = [rhythm(r)]
  if (r.until) out.push(`until ${shortDay.format(dayOf(r.until))}`)
  else if (r.count) out.push(`${r.count} times`)
  if (r.except) out.push(r.except === 1 ? 'except one time' : `except ${r.except} times`)
  return out.join(', ')
}

export function kindText(i: MailInvite): string {
  const who = i.who ? personName(i.who) : 'Somebody'
  switch (i.kind) {
    case 'invitation':
      return 'Invitation'
    case 'change':
      return 'Changed invitation'
    case 'cancelled':
      return 'Cancelled'
    case 'answer':
      if (i.said === 'yes') return `${who} says yes`
      if (i.said === 'no') return `${who} says no`
      return i.said === 'maybe' ? `${who} says maybe` : `Answer of ${who}`
    case 'proposal':
      return `${who} proposes another time`
    default:
      return 'Event'
  }
}

export const ANSWERS: { said: MailAnswer; label: string }[] = [
  { said: 'yes', label: 'Yes' },
  { said: 'maybe', label: 'Maybe' },
  { said: 'no', label: 'No' },
]

export const answerLabel = (said: MailAnswer): string =>
  ANSWERS.find((a) => a.said === said)?.label ?? said

/** What the calendar app gets. Null for what does not fit in one appointment: that takes the file. */
export function calendarEvent(i: MailInvite): CalendarEvent | null {
  if (i.repeats || (!i.start && !i.day)) return null
  return {
    title: i.title || 'Event',
    notes: [i.organizer ? formatAddress(i.organizer) : '', i.link ?? ''].filter(Boolean).join('\n'),
    start: i.start || dayOf(i.day ?? ''),
    end: i.end,
    days: i.day ? { first: i.day, last: i.last_day || i.day } : undefined,
    place: i.place,
  }
}
