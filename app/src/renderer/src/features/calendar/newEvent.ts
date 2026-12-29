import { calendarLookOf } from '@/lib/calendarLook'
import { startOfDay } from '@/lib/time'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'

/** A new event on the day of the page: at the next whole hour today, at nine on another day. */
export function newEvent(day: number): void {
  const now = new Date()
  const start = new Date(day)
  start.setHours(startOfDay(day) === startOfDay(now.getTime()) ? now.getHours() + 1 : 9, 0, 0, 0)
  const { openDialog, prefs } = useStore.getState()
  openDialog({
    type: 'calendar-edit',
    start: {
      start: start.getTime(),
      end: start.getTime() + calendarLookOf(prefs).length * 60_000,
    },
  })
}

/** The same from any page. Without a calendar to write in, the page of the calendar says what to do. */
export function newEventToday(): void {
  if (useCalendar.getState().overview?.calendars.some((c) => !c.read_only)) newEvent(Date.now())
  else useStore.getState().setView('calendar')
}
