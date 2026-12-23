import type { CalendarEvent } from '@shared/ipc'
import { downloadBlob, fileName } from './files'
import { isWebVersion } from './web'

export const canOpenEvent = (): boolean => isWebVersion || !!window.atrium?.openEvent

/** Opens an appointment in the calendar app. A browser downloads it, and the calendar opens that. */
export async function openEvent(event: CalendarEvent): Promise<void> {
  if (!isWebVersion) return window.atrium?.openEvent(event)
  const { calendarFile, readEvent } = await import('@shared/ics')
  const safe = readEvent(event)
  if (!safe) throw new Error('Not an appointment.')
  const text = calendarFile(safe, `${crypto.randomUUID()}@atrium`, Date.now())
  downloadBlob(new Blob([text], { type: 'text/calendar' }), fileName(safe.title, 'ics'))
}
