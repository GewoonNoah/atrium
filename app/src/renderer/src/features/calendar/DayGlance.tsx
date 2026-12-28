import { useEffect, useMemo, type CSSProperties } from 'react'
import type { CalendarItem } from '@/api/calendar'
import { hoursAround, placeDay, shownItems } from '@/lib/agenda'
import { copiesOf, mergeEvents } from '@/lib/mergeEvents'
import { addDays, formatClock, startOfDay } from '@/lib/time'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { useEventColor } from './colors'
import { titleOf } from './text'

/** The hours around an event, so that you see what comes before and after it. */
export function DayGlance({ event }: { event: CalendarItem }) {
  const months = useCalendar((s) => s.months)
  const waiting = useCalendar((s) => s.waiting)
  const calendars = useCalendar((s) => s.overview?.calendars)
  const choices = useStore((s) => s.prefs.calendarMerged)
  const colorOf = useEventColor()
  const day = startOfDay(event.start)
  const [from, to] = hoursAround(event, day)

  // An event can also be opened from a page that did not read its month.
  useEffect(() => useCalendar.getState().peek(day), [day])

  const placed = useMemo(() => {
    const own = new Set(copiesOf(event).map((c) => c.id))
    const all = shownItems(months, waiting, calendars ?? [], day, addDays(day, 1))
    const others = mergeEvents(all, choices).filter((e) => !copiesOf(e).some((c) => own.has(c.id)))
    return placeDay([...others, event], day).filter(
      (p) => p.top < to * 60 && p.top + p.height > from * 60,
    )
  }, [event, months, waiting, calendars, choices, day, from, to])

  const at = (minutes: number): string => `calc(${minutes / 60} * var(--cal-hour))`
  return (
    <div className="cal-glance" style={{ '--hours': to - from } as CSSProperties}>
      <div className="cal-glance-hours" aria-hidden="true">
        {Array.from({ length: to - from + 1 }, (_, i) => (
          <span key={i} style={{ top: at(i * 60) }}>
            <small>{formatClock(new Date(day).setHours(from + i))}</small>
          </span>
        ))}
      </div>
      <div className="cal-glance-events">
        {placed.map((p) => {
          // What began earlier starts at the edge, so that its title is there.
          const top = Math.max(p.top - from * 60, -8)
          const height = p.top + p.height - from * 60 - top
          const mine = p.event === event
          const style = {
            ...colorOf(p.event),
            top: at(top),
            height: at(height),
            left: `${(p.column / p.columns) * 100}%`,
            width: `${100 / p.columns}%`,
          }
          const text = (
            <>
              <b>
                <bdi>{titleOf(p.event)}</bdi>
              </b>
              <span>{formatClock(p.event.start)}</span>
            </>
          )
          const name = `cal-event${height < 57 ? ' short' : ''}${height < 30 ? ' tiny' : ''}`
          return mine ? (
            <div key={p.event.id} className={`${name} this`} style={style} aria-hidden="true">
              {text}
            </div>
          ) : (
            <button
              key={p.event.id}
              type="button"
              className={name}
              style={style}
              onClick={() =>
                useStore.getState().openDialog({ type: 'calendar-event', event: p.event })
              }
            >
              {text}
            </button>
          )
        })}
      </div>
    </div>
  )
}
