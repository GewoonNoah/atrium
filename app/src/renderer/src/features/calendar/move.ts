import type { CalendarDraft, CalendarItem } from '@/api/calendar'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { eventWhen } from './text'

const draftOf = (e: CalendarItem, start: number, end: number): CalendarDraft => ({
  calendar_id: e.calendar_id,
  title: e.title,
  start,
  end,
  place: e.place,
  notes: e.notes,
  link: e.link,
  zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
})

/**
 * Puts an event at another time. With guests it asks first, because they may hear about it, and for an
 * event that repeats whether every time goes along.
 */
export function moveEvent(event: CalendarItem, start: number, end: number): void {
  const { openDialog, showToast } = useStore.getState()
  const { save } = useCalendar.getState()
  const draft = draftOf(event, start, end)
  const asks = event.repeats && useCalendar.getState().overview?.series
  if (event.guests || asks) return openDialog({ type: 'calendar-edit', event, start: draft })
  const moved = { ...event, start, end }
  const saved = save(draft, event)
  const back = async (): Promise<void> => {
    if (await saved) await save(draftOf(event, event.start, event.end), moved)
  }
  showToast(`Moved to ${eventWhen(moved)}`, event.repeats ? {} : { undo: () => void back() })
}
