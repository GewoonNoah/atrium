import { useEffect, useMemo, useRef, useState } from 'react'
import type { CalendarItem } from '@/api/calendar'
import { dayKey, isLong, isOn, isWeekend, placeBars, weekNumber } from '@/lib/agenda'
import type { CalendarLook } from '@/lib/calendarLook'
import { formatClock } from '@/lib/time'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { useEventColor } from './colors'
import { eventWhen, titleOf } from './text'

const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short' })
const full = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
/** The number of the day, and one line in the styles. */
const HEAD = 32
const LINE = 23

export function MonthGrid(props: {
  days: number[]
  at: number
  today: number
  events: CalendarItem[]
  look: CalendarLook
}) {
  const { days, at, today, events, look } = props
  const size = look.week.weekends ? 7 : 5
  const grid = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(0)
  useEffect(() => {
    const el = grid.current
    if (!el) return
    const watch = new ResizeObserver(() => setHeight(el.clientHeight))
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  const weeks = useMemo(
    () =>
      Array.from({ length: days.length / size }, (_, i) => days.slice(i * size, (i + 1) * size)),
    [days, size],
  )
  const room = Math.max(1, Math.floor((height / weeks.length - HEAD) / LINE))
  return (
    <div
      className={`cal-month${look.weekNumbers ? ' numbered' : ''}`}
      style={{ '--days': size } as React.CSSProperties}
    >
      <div className="cal-month-head" aria-hidden="true">
        {look.weekNumbers && <span />}
        {weeks[0]!.map((d) => (
          <span key={d}>{weekday.format(d)}</span>
        ))}
      </div>
      <div ref={grid} className="cal-weeks">
        {weeks.map((week) => (
          <Week
            key={week[0]}
            week={week}
            month={dayKey(at).slice(0, 7)}
            today={today}
            events={events}
            room={room}
            look={look}
          />
        ))}
      </div>
    </div>
  )
}

function Week(props: {
  week: number[]
  month: string
  today: number
  events: CalendarItem[]
  /** How many lines fit under the number of the day. */
  room: number
  look: CalendarLook
}) {
  const { week, month, today, events, room, look } = props
  /** The column of the first day. */
  const first = look.weekNumbers ? 2 : 1
  const now = Date.now()
  const bars = useMemo(() => placeBars(events, week, true), [events, week])
  const colorOf = useEventColor()
  // Where not everything fits, the last line says how much there is more.
  const full7 = week.map((_, i) =>
    bars.some((b) => b.row >= room && b.from <= i && i < b.from + b.days),
  )
  const limit = (b: (typeof bars)[number]): number =>
    full7.slice(b.from, b.from + b.days).some(Boolean) ? room - 1 : room
  const seen = bars.filter((b) => b.row < limit(b))
  const { openDialog } = useStore.getState()
  return (
    <div className="cal-week">
      {look.weekNumbers && (
        <button
          type="button"
          className="cal-number"
          aria-label={`Week ${weekNumber(week)}`}
          title={`Week ${weekNumber(week)}`}
          onClick={() => useCalendar.getState().go(week[0]!, 'week')}
        >
          {weekNumber(week)}
        </button>
      )}
      {week.map((d, i) => {
        const more =
          bars.filter((b) => b.from <= i && i < b.from + b.days).length -
          seen.filter((b) => b.from <= i && i < b.from + b.days).length
        const count = events.filter((e) => isOn(e, d)).length
        return (
          <div
            key={d}
            className={`cal-cell${dayKey(d).startsWith(month) ? '' : ' other'}${d === today ? ' today' : ''}${isWeekend(d) ? ' weekend' : ''}`}
            style={{ gridColumn: `${i + first} / ${i + first + 1}` }}
          >
            <button
              type="button"
              aria-label={`${full.format(d)}, ${count} events`}
              aria-current={d === today ? 'date' : undefined}
              onClick={() => useCalendar.getState().go(d, 'day')}
            >
              {new Date(d).getDate()}
            </button>
            {more > 0 && (
              <button
                type="button"
                className="cal-more"
                onClick={() => useCalendar.getState().go(d, 'day')}
              >
                {`${more} more`}
              </button>
            )}
          </div>
        )
      })}
      {seen.map((b) => (
        <button
          key={b.event.id}
          type="button"
          className={
            (isLong(b.event)
              ? `cal-bar${b.before ? ' before' : ''}${b.after ? ' after' : ''}`
              : 'cal-dot') + (look.dimPast && !b.event.day && b.event.end <= now ? ' past' : '')
          }
          style={{
            ...colorOf(b.event),
            gridRow: b.row + 2,
            gridColumn: `${b.from + first} / span ${b.days}`,
          }}
          title={`${titleOf(b.event)}\n${eventWhen(b.event)}`}
          onClick={() => openDialog({ type: 'calendar-event', event: b.event })}
        >
          {!isLong(b.event) && <time>{formatClock(b.event.start)}</time>}
          <bdi className="truncate">{titleOf(b.event)}</bdi>
        </button>
      ))}
    </div>
  )
}
