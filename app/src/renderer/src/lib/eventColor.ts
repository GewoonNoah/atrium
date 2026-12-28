import type { Calendar, CalendarItem } from '@/api/calendar'

const HEX = /^#[0-9a-f]{6}$/i

/** The color you chose for a calendar in Atrium. */
function chosenColor(c: Calendar | undefined, own: Record<string, string>): string | undefined {
  const chosen = c && Object.hasOwn(own, c.id) ? own[c.id] : undefined
  return chosen && HEX.test(chosen) ? chosen : undefined
}

/** Your own color for a calendar, or the one it came with. */
export const colorOfCalendar = (
  c: Calendar | undefined,
  own: Record<string, string>,
): string | undefined => chosenColor(c, own) ?? c?.color

/**
 * The color you chose for the calendar goes first: an event can come with a color that somebody
 * else gave it. Without your choice it is the color of the event, or else the one of its calendar.
 */
export const colorOfEvent = (
  e: Pick<CalendarItem, 'color'> | undefined,
  c: Calendar | undefined,
  own: Record<string, string>,
): string | undefined => chosenColor(c, own) ?? e?.color ?? c?.color
