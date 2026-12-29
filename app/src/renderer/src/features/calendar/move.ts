import type { CalendarDraft, CalendarItem } from '@/api/calendar'
import { shiftedBy, type Moment } from '@/lib/agenda'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { usePicked } from '@/store/calendarPicked'
import { eventWhen } from './text'

const draftOf = (e: CalendarItem, to: Moment): CalendarDraft => ({
  calendar_id: e.calendar_id,
  title: e.title,
  start: to.start,
  end: to.end,
  ...(to.day && { day: to.day, last_day: to.last_day }),
  place: e.place,
  notes: e.notes,
  link: e.link,
  zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
})

interface Move {
  event: CalendarItem
  to: Moment
}

/**
 * Saves the other times and gives the way back. They all show at once, but go to the calendar one after
 * the other: two times of a series can be in one file there, and the second would then be refused.
 */
function put(moves: Move[]): () => Promise<void> {
  const { save } = useCalendar.getState()
  let turn: Promise<boolean> | undefined
  const saved = moves.map(({ event, to }) => (turn = save(draftOf(event, to), event, false, turn)))
  return async () => {
    const done = await Promise.all(saved)
    put(
      moves.flatMap(({ event, to }, i) =>
        done[i] ? { event: { ...event, ...to }, to: event } : [],
      ),
    )
  }
}

/**
 * Puts an event at another time. With guests it asks first, because they may hear about it, and for an
 * event that repeats whether every time goes along.
 */
export function moveEvent(event: CalendarItem, to: Moment): void {
  const { openDialog, showToast } = useStore.getState()
  const asks = event.repeats && useCalendar.getState().overview?.series
  if (event.guests || asks)
    return openDialog({ type: 'calendar-edit', event, start: draftOf(event, to) })
  const back = put([{ event, to }])
  showToast(
    `Moved to ${eventWhen({ ...event, ...to })}`,
    event.repeats ? {} : { undo: () => void back() },
  )
}

/** Moves these events by as many days and minutes. It asks once for all of them. */
export function moveGroup(events: readonly CalendarItem[], days: number, minutes = 0): void {
  const { openDialog, showToast } = useStore.getState()
  const { clear } = usePicked.getState()
  if (events.length === 1) {
    clear()
    return moveEvent(events[0]!, shiftedBy(events[0]!, days, minutes))
  }
  const repeats = events.some((e) => e.repeats)
  const run = (): void => {
    clear()
    const back = put(events.map((event) => ({ event, to: shiftedBy(event, days, minutes) })))
    // One time of a series gets another id, so it cannot be put back from here.
    showToast(`Moved ${events.length} events`, repeats ? {} : { undo: () => void back() })
  }
  const guests = events.some((e) => e.guests)
  if (!guests && !repeats) return run()
  openDialog({
    type: 'confirm',
    title: `Move ${events.length} events?`,
    text: [
      guests && 'Other people are invited, and your calendar may tell them about a change.',
      repeats && 'Of an event that repeats, only this time moves.',
    ]
      .filter(Boolean)
      .join(' '),
    action: 'Move',
    run,
  })
}
