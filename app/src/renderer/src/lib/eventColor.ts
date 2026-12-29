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

/** The colors to choose from for a calendar. */
export const CALENDAR_COLORS = [
  { color: '#dc2626', name: 'Red' },
  { color: '#ea580c', name: 'Orange' },
  { color: '#d97706', name: 'Amber' },
  { color: '#65a30d', name: 'Lime' },
  { color: '#16a34a', name: 'Green' },
  { color: '#0d9488', name: 'Teal' },
  { color: '#0284c7', name: 'Sky' },
  { color: '#2563eb', name: 'Blue' },
  { color: '#4f46e5', name: 'Indigo' },
  { color: '#9333ea', name: 'Purple' },
  { color: '#db2777', name: 'Pink' },
  { color: '#64748b', name: 'Grey' },
] as const

/** Your own colors with these calendars in one color, or back in the ones they came with. */
export function withColor(
  own: Record<string, string>,
  ids: readonly string[],
  color: string | null,
): Record<string, string> {
  const rest = Object.entries(own).filter(([id]) => !ids.includes(id))
  return Object.fromEntries(color ? [...rest, ...ids.map((id) => [id, color])] : rest)
}

/** Reads a color from an AI agent: a name, a hex color, or null for the one a calendar came with. */
export function parseCalendarColor(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (text === 'original') return null
  const named = CALENDAR_COLORS.find((c) => c.name.toLowerCase() === text)?.color
  if (named) return named
  if (HEX.test(text)) return text
  const names = CALENDAR_COLORS.map((c) => c.name.toLowerCase()).join(', ')
  throw new Error(`color must be one of: ${names}, original, or a color such as #0d9488`)
}
