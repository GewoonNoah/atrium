import type { Calendar, CalendarItem } from '@/api/calendar'
import { isLong, shownItems } from '@/lib/agenda'
import { mergeEvents } from '@/lib/mergeEvents'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'

const AHEAD = 12 * 3_600_000

/** What goes on now, or else what comes next in half a day. */
export function nextOf(
  months: Parameters<typeof shownItems>[0],
  waiting: Parameters<typeof shownItems>[1],
  calendars: readonly Calendar[],
  choices: Parameters<typeof mergeEvents>[1],
  now: number,
): CalendarItem | undefined {
  const list = mergeEvents(
    shownItems(months, waiting, [...calendars], now, now + AHEAD),
    choices,
  ).filter((e) => !isLong(e) && e.end > now)
  // What starts in a moment matters more than what is going on.
  return list.find((e) => e.start > now && e.start - now < 15 * 60_000) ?? list[0]
}

/** Opens that event, from any page. */
export async function openNextEvent(): Promise<void> {
  const s = useStore.getState()
  const now = Date.now()
  const { overview, need } = useCalendar.getState()
  if (!overview?.accounts.length) return s.setView('calendar')
  // The page of the calendar has these already, and says itself what it needs.
  if (s.view !== 'calendar') await need(now, now + AHEAD)
  const { months, waiting } = useCalendar.getState()
  const event = nextOf(months, waiting, overview.calendars, s.prefs.calendarMerged, now)
  if (event) s.openDialog({ type: 'calendar-event', event })
  else s.showToast('No event in the next 12 hours')
}
