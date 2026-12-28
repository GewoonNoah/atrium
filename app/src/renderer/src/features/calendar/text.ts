import type { CalendarItem } from '@/api/calendar'
import { spanOf } from '@/lib/agenda'
import { addDays, formatClock, startOfDay } from '@/lib/time'

const day = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
const dayYear = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
})

export const dayText = (at: number): string =>
  (new Date(at).getFullYear() === new Date().getFullYear() ? day : dayYear).format(at)

/** When an event is, in words. */
export function eventWhen(e: CalendarItem): string {
  const [start, end] = spanOf(e)
  if (e.day) {
    const last = addDays(end, -1)
    return last > start ? `${dayText(start)} to ${dayText(last)}` : dayText(start)
  }
  if (startOfDay(start) === startOfDay(Math.max(start, end - 1)))
    return end > start
      ? `${dayText(start)}, ${formatClock(start)} to ${formatClock(end)}`
      : `${dayText(start)}, ${formatClock(start)}`
  return `${dayText(start)}, ${formatClock(start)} to ${dayText(end)}, ${formatClock(end)}`
}

/** The same on two lines: the day, and below it the times. Over the night it is one line. */
export function eventLines(e: CalendarItem): [day: string, times?: string] {
  const [start, end] = spanOf(e)
  if (e.day) return [eventWhen(e), 'All day']
  if (startOfDay(start) !== startOfDay(Math.max(start, end - 1))) return [eventWhen(e)]
  return [
    dayText(start),
    end > start ? `${formatClock(start)} to ${formatClock(end)}` : formatClock(start),
  ]
}

/** The times next to an event in the list of one day. */
export function timesOn(e: CalendarItem, on: number): [first: string, then?: string] {
  if (e.day || (e.start <= on && e.end >= addDays(on, 1))) return ['All day']
  if (e.start < on) return [`Until ${formatClock(e.end)}`]
  return e.end > e.start ? [formatClock(e.start), formatClock(e.end)] : [formatClock(e.start)]
}

/** How far away the start is: "in 25 min". Empty when it is more than half a day. */
export function untilText(start: number, now: number): string {
  const minutes = Math.ceil((start - now) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `in ${minutes} min`
  const hours = Math.round(minutes / 60)
  if (hours > 12) return ''
  return hours === 1 ? 'in 1 hour' : `in ${hours} hours`
}

export const titleOf = (e: CalendarItem): string => e.title || 'Without a title'
