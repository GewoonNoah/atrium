import type { Calendar, CalendarAccount, CalendarItem } from '@/api/calendar'

/**
 * The calendars that an event can be in after a change. One with guests can only go along inside Calendar
 * by Infaris: anywhere else it would be made again, and the guests would hear that it is cancelled. The same
 * goes for a whole series, which would lose the times of it that were changed or deleted.
 */
export function placesFor(
  event: CalendarItem,
  calendars: readonly Calendar[],
  accounts: readonly CalendarAccount[],
  series = false,
): Calendar[] {
  const own = calendars.find((c) => c.id === event.calendar_id)
  const whole = series && event.repeats
  if (!event.guests && !whole) return [...calendars]
  const infaris = accounts.find((a) => a.id === own?.account_id)?.provider === 'infaris'
  return calendars.filter(
    (c) => c === own || (infaris && (whole || !event.repeats) && c.account_id === own?.account_id),
  )
}
