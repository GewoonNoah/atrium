import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CalendarItem } from '@/api/calendar'
import {
  dayKey,
  daysOf,
  isLong,
  isOn,
  isWeekend,
  monthKey,
  placeBars,
  startOfWeek,
  weekNumber,
  weeksAfter,
} from '@/lib/agenda'
import type { CalendarLook } from '@/lib/calendarLook'
import { addDays, formatClock } from '@/lib/time'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { useEventColor } from './colors'
import { hintOf, MergedMark } from './merge'
import { titleOf } from './text'

const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short' })
const full = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
/** The number of the day, and one line in the styles. */
const HEAD = 32
const LINE = 23
/** How many weeks fit on the page, and the least height of one. */
const ROWS = 5
const LOWEST = 84
/** The weeks above and below the page that are there already. */
const SPARE = 3
/** How many weeks you can scroll back and ahead from today. */
const FAR = 520
const shortMonth = new Intl.DateTimeFormat('en-GB', { month: 'short' })

const firstOf = (at: number): number => {
  const d = new Date(at)
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime()
}

/** The weeks under each other, as far as you scroll. The page is about the month in the middle. */
export function MonthGrid(props: {
  at: number
  today: number
  events: CalendarItem[]
  look: CalendarLook
}) {
  const { at, today, events, look } = props
  const { first: weekStart } = look.week
  const jump = useCalendar((s) => s.jump)
  const scroller = useRef<HTMLDivElement>(null)
  const first = useMemo(() => addDays(startOfWeek(today, weekStart), -FAR * 7), [today, weekStart])
  /** The first of the month on top, or lower when the day would not be on the page. */
  const placeOf = (day: number): number =>
    Math.max(weeksAfter(first, firstOf(day)), weeksAfter(first, day) - ROWS + 1)

  const [row, setRow] = useState(0)
  /** The week that is on top. */
  const [top, setTop] = useState(() => placeOf(at))
  /** The same with the part that is scrolled past, to stay there when the height changes. */
  const place = useRef(top)
  /** Where a button is scrolling to. The months on the way do not count. */
  const target = useRef<number | null>(null)

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const measure = (): void => setRow(Math.max(LOWEST, Math.floor(el.clientHeight / ROWS)))
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])

  const before = useRef({ jump, first })
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || !row) return
    const old = before.current
    before.current = { jump, first }
    if (old.jump === jump && old.first === first) {
      target.current = null
      el.scrollTop = place.current * row
      return
    }
    const to = placeOf(at)
    const near = old.first === first && Math.abs(to - place.current) <= ROWS * 2
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    target.current = Math.abs(el.scrollTop - to * row) < 2 ? null : to * row
    el.scrollTo({ top: to * row, behavior: near && !still ? 'smooth' : 'instant' })
    // Only a jump, another height and another first day move the page, and not the scrolling itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump, first, row])

  const onScroll = (): void => {
    const el = scroller.current
    if (!el || !row) return
    place.current = el.scrollTop / row
    setTop(Math.floor(place.current))
    if (target.current !== null) {
      if (Math.abs(el.scrollTop - target.current) < 2) target.current = null
      return
    }
    const middle = addDays(first, Math.floor(place.current + el.clientHeight / row / 2) * 7 + 3)
    if (monthKey(middle) === monthKey(useCalendar.getState().at)) return
    // A new event, or going to the week, is about today or else about the first of the month.
    const month = monthKey(middle) === monthKey(today) ? today : firstOf(middle)
    useCalendar.getState().passed(month)
  }
  const letGo = (): void => {
    target.current = null
  }

  const from = Math.max(0, top - SPARE)
  const to = Math.min(FAR * 2, top + ROWS + SPARE)
  const weeks = Array.from({ length: to - from + 1 }, (_, i) => addDays(first, (from + i) * 7))
  const room = Math.max(1, Math.floor((row - HEAD) / LINE))
  return (
    <div
      className={`cal-month${look.weekNumbers ? ' numbered' : ''}`}
      style={
        { '--days': look.week.weekends ? 7 : 5, '--cal-week': `${row}px` } as React.CSSProperties
      }
    >
      <div className="cal-month-head" aria-hidden="true">
        {look.weekNumbers && <span />}
        {daysOf('week', at, look.week).map((d) => (
          <span key={new Date(d).getDay()}>{weekday.format(d)}</span>
        ))}
      </div>
      <div
        ref={scroller}
        className="cal-weeks"
        onScroll={onScroll}
        onWheel={letGo}
        onTouchStart={letGo}
      >
        {row > 0 && (
          <div style={{ height: (FAR * 2 + 1) * row, paddingTop: from * row }}>
            {weeks.map((start) => (
              <Week
                key={start}
                start={start}
                month={monthKey(at)}
                today={today}
                events={events}
                room={room}
                look={look}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

const Week = memo(function Week(props: {
  start: number
  month: string
  today: number
  events: CalendarItem[]
  /** How many lines fit under the number of the day. */
  room: number
  look: CalendarLook
}) {
  const { start, month, today, events, room, look } = props
  const week = useMemo(() => daysOf('week', start, look.week), [start, look.week])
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
              {new Date(d).getDate() === 1 && <span> {shortMonth.format(d)}</span>}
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
          title={hintOf(b.event)}
          onClick={() => openDialog({ type: 'calendar-event', event: b.event })}
        >
          {!isLong(b.event) && <time>{formatClock(b.event.start)}</time>}
          <bdi className="truncate">{titleOf(b.event)}</bdi>
          <MergedMark event={b.event} />
        </button>
      ))}
    </div>
  )
})
