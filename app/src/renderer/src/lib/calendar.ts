import type { CalendarEvent } from '@shared/ipc'
import type { EventSource } from './eventSource'
import { downloadBlob, fileName } from './files'
import { isWebVersion } from './web'
import { useStore } from '@/store'
import { canWrite } from '@/store/calendar'

export const canOpenEvent = (): boolean => canWrite() || isWebVersion || !!window.atrium?.openEvent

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
