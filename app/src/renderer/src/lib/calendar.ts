import type { CalendarEvent } from '@shared/ipc'
import type { CalendarItem } from '@/api/calendar'
import { spanOf } from './agenda'
import type { EventSource } from './eventSource'
import { downloadBlob, fileName } from './files'
import { IN_CALENDAR } from './searchScope'
import { isWebVersion } from './web'
import { useStore } from '@/store'
import { canWrite, useCalendar } from '@/store/calendar'

export const canOpenEvent = (): boolean => canWrite() || isWebVersion || !!window.atrium?.openEvent

/** Goes to a day in the calendar of Atrium, with an event of that day open. */
export function showInCalendar(at: number, event?: CalendarItem): void {
  useCalendar.getState().go(at)
  const s = useStore.getState()
  s.setView('calendar')
  if (event) s.openDialog({ type: 'calendar-event', event })
}

export const showEvent = (event: CalendarItem): void => showInCalendar(spanOf(event)[0], event)

/** Opens the search for events only. Without a calendar it is about everything. */
export function searchCalendar(): void {
  const connected = !!useCalendar.getState().overview?.accounts.length
  useStore.getState().setPaletteOpen(true, connected ? [{ key: 'in', value: IN_CALENDAR }] : [])
}

/**
 * Puts an appointment in a calendar. With one connected in Atrium that is filled in here. Without
 * one it goes to the calendar app; a browser downloads it, and the calendar opens that.
 */
export async function openEvent(event: CalendarEvent, source?: EventSource): Promise<void> {
  if (canWrite()) {
    const { title, notes, start, end = start + 3_600_000, place, days } = event
    useStore.getState().openDialog({
      type: 'calendar-edit',
      source,
      start: { title, notes, start, end, place, day: days?.first, last_day: days?.last },
    })
    return
  }
  if (!isWebVersion) return window.atrium?.openEvent(event)
  const { calendarFile, readEvent } = await import('@shared/ics')
  const safe = readEvent(event)
  if (!safe) throw new Error('Not an appointment.')
  const text = calendarFile(safe, `${crypto.randomUUID()}@atrium`, Date.now())
  downloadBlob(new Blob([text], { type: 'text/calendar' }), fileName(safe.title, 'ics'))
}
