import type { CalendarItem } from '@/api/calendar'
import { hash } from './mergeEvents'

/**
 * From which message or mail an event was made, so that you can go back to it. A calendar has no
 * place for that, so it stays on this computer, without the title of the event.
 */
export type EventSource =
  { type: 'chat'; id: string; chat_id: string } | { type: 'mail'; id: string }

const KEY = 'atrium.calendar.sources'
const MOST = 300

type Named = Pick<CalendarItem, 'title' | 'start'>
/** A new event gets its id from its calendar, so it is known by its name and time. */
const keyOf = (e: Named): string => hash(`${e.title.trim().toLowerCase()}\n${e.start}`)

function read(): [string, EventSource][] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(raw) ? (raw as [string, EventSource][]) : []
  } catch {
    return []
  }
}

export const sourceOf = (e: Named): EventSource | undefined => {
  const key = keyOf(e)
  return read().find((entry) => entry[0] === key)?.[1]
}

/** Keeps where an event came from, also when it gets another name or time. */
export function keepSource(source: EventSource | undefined, next: Named): void {
  if (!source) return
  const key = keyOf(next)
  try {
    const rest = read().filter((entry) => entry[0] !== key)
    localStorage.setItem(KEY, JSON.stringify([[key, source], ...rest].slice(0, MOST)))
  } catch {
    // Storage may be unavailable; then there is no way back.
  }
}
