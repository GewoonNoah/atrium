import { useCallback, type CSSProperties } from 'react'
import type { Calendar, CalendarItem } from '@/api/calendar'
import { contrast } from '@/lib/colors'
import { colorOfCalendar, colorOfEvent } from '@/lib/eventColor'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'

const HEX = /^#[0-9a-f]{6}$/i
const DARK = '#15171c'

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

export const useCalendarColor = (c: Calendar | undefined): string | undefined =>
  colorOfCalendar(
    c,
    useStore((s) => s.prefs.calendarColors),
  )

/** The color as variables for the styles, with the text that can be read on it. */
export function colorStyle(color: string | undefined): CSSProperties {
  if (!color) return {}
  const light = !HEX.test(color) || contrast(color, '#ffffff') >= contrast(color, DARK)
  return { '--event': color, '--on-event': light ? '#ffffff' : DARK } as CSSProperties
}

/** Gives an event its color, see colorOfEvent. */
export function useEventColor(): (e: CalendarItem) => CSSProperties {
  const calendars = useCalendar((s) => s.overview?.calendars)
  const own = useStore((s) => s.prefs.calendarColors)
  return useCallback(
    (e) =>
      colorStyle(
        colorOfEvent(
          e,
          calendars?.find((c) => c.id === e.calendar_id),
          own,
        ),
      ),
    [calendars, own],
  )
}
