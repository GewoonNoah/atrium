import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { Plus } from 'lucide-react'
import type { CalendarItem } from '@/api/calendar'
import { useNow } from '@/hooks/useNow'
import { usePan } from '@/hooks/usePan'
import {
  dayKey,
  daysOf,
  isWeekend,
  placeBars,
  placeDay,
  weekNumber,
  type Placed,
} from '@/lib/agenda'
import type { CalendarLook } from '@/lib/calendarLook'
import { addDays, formatClock } from '@/lib/time'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { useEventColor } from './colors'
import { acrossStyle, BarBody, EventBody } from './EventBox'
import { moveEvent } from './move'
import { hintOf } from './merge'
import { Pages } from './Pages'
import { titleOf } from './text'

const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short' })
const letter = new Intl.DateTimeFormat('en-GB', { weekday: 'narrow' })
const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
const full = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
const HOURS = Array.from({ length: 24 }, (_, h) => h)
const DAY_MINUTES = 24 * 60
const STEP = 15
const percent = (minutes: number): string => `${(minutes / DAY_MINUTES) * 100}%`

/** A time on the clock of a day. */
const clockOf = (day: number, minutes: number): number => new Date(day).setHours(0, minutes, 0, 0)

const show = (event: CalendarItem): void =>
  useStore.getState().openDialog({ type: 'calendar-event', event })

const fresh = (day: number, from: number, to: number): void =>
  useStore.getState().openDialog({
    type: 'calendar-edit',
    start: { start: clockOf(day, from), end: clockOf(day, to) },
  })

interface Props {
  days: number[]
  today: number
  events: CalendarItem[]
  writable: boolean
  look: CalendarLook
  /** For a finger, which pulls the days to the side: says how many days it went. */
  onPan?: (days: number) => void
}

/** An event that the mouse has hold of, in minutes on the clock of a day. */
interface Held {
  event: CalendarItem
  day: number
  top: number
  height: number
}
type Grab = (e: PointerEvent, p: Placed, day: number, end: boolean) => void

/** One day or a week, with the hours from top to bottom. */
export function HourGrid({ days, today, events, writable, look, onPan }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const rows = useMemo(
    () => placeBars(events, days).reduce((n, b) => Math.max(n, b.row + 1), 0),
    [events, days],
  )
  // One or two days have their date above them; a week has a letter and a number on a phone.
  const few = days.length <= 2
  const narrow = !!onPan && !few
  // A week goes on by whole weeks, and one or two days go on day by day.
  const by = onPan ? (few ? days.length : 7) : 0
  usePan(root, {
    on: !!onPan,
    stops: few ? days.length : 1,
    onGo: (n) => onPan?.(few ? n : n * 7),
  })

  // The morning is what most people come for; the night is above it.
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const hour = Math.max(0, Math.min(new Date().getHours() - 2, 8))
    // A little higher, so that the time next to the line is there as a whole.
    el.scrollTop = (el.scrollHeight / 24) * hour - 10
  }, [])

  const [held, setHeld] = useState<Held | null>(null)
  const drop = useRef<(() => void) | null>(null)
  useEffect(() => () => drop.current?.(), [])

  /** Takes an event to another time or day with the mouse, or its end to another time. */
  const grab: Grab = (e, p, day, atEnd) => {
    const { event } = p
    if (e.button !== 0 || e.pointerType !== 'mouse' || !event.can_edit || event.start < day) return
    e.stopPropagation()
    const columns = [...scroller.current!.querySelectorAll('.here > .cal-column')]
    const minuteAt = (y: number): number => {
      const box = columns[0]!.getBoundingClientRect()
      return ((y - box.top) / box.height) * DAY_MINUTES
    }
    const snap = (minutes: number): number => Math.round(minutes / STEP) * STEP
    const length = (event.end - event.start) / 60_000
    const grip = minuteAt(e.clientY) - p.top
    let to: Held | null = null
    const move = (m: globalThis.PointerEvent): void => {
      if (!to && Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < 5) return
      const at = minuteAt(m.clientY)
      if (atEnd) {
        const height = Math.min(snap(at), DAY_MINUTES) - p.top
        to = { event, day, top: p.top, height: Math.max(STEP, height) }
      } else {
        const found = columns.findIndex((c) => m.clientX < c.getBoundingClientRect().right)
        const top = Math.max(0, Math.min(snap(at - grip), DAY_MINUTES - STEP))
        to = { event, day: days[found < 0 ? days.length - 1 : found]!, top, height: length }
      }
      setHeld(to)
    }
    const end = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', end)
      window.removeEventListener('keydown', onKey, true)
      drop.current = null
      setHeld(null)
    }
    const up = (): void => {
      end()
      if (!to) return
      // Letting go is a click as well, which would open the event.
      const quiet = (c: MouseEvent): void => c.stopPropagation()
      window.addEventListener('click', quiet, { capture: true, once: true })
      setTimeout(() => window.removeEventListener('click', quiet, true))
      const start = atEnd ? event.start : clockOf(to.day, to.top)
      const stop = atEnd ? clockOf(day, to.top + to.height) : start + length * 60_000
      if (start !== event.start || stop !== event.end) moveEvent(event, start, stop)
    }
    const onKey = (k: KeyboardEvent): void => {
      if (k.key !== 'Escape') return
      k.stopPropagation()
      end()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', end)
    window.addEventListener('keydown', onKey, true)
    drop.current = end
  }

  const column = (d: number): Omit<ColumnProps, 'now'> => ({
    day: d,
    events,
    writable,
    look,
    narrow,
    held,
    onGrab: grab,
  })

  return (
    <div
      ref={root}
      className={`cal-hours${held ? ' holding' : ''}${few ? ' few' : ''}${narrow ? ' narrow' : ''}`}
      style={{ '--days': days.length, '--cal-hour': `${look.hour}px` } as React.CSSProperties}
    >
      <div className="cal-days-head">
        <span className="cal-week-number">
          {(few || narrow) && `Wk ${weekNumber(daysOf('week', days[0]!, look.week))}`}
        </span>
        <Pages days={days} by={by}>
          {(shown) =>
            shown.map((d) => (
              <button
                key={d}
                type="button"
                className={d === today ? 'today' : isWeekend(d) ? 'weekend' : ''}
                aria-label={full.format(d)}
                aria-current={d === today ? 'date' : undefined}
                onClick={() => useCalendar.getState().go(d, 'day')}
              >
                {few ? (
                  `${weekday.format(d)} – ${date.format(d)}`
                ) : narrow ? (
                  <>
                    <span>{letter.format(d)}</span> <b>{new Date(d).getDate()}</b>
                  </>
                ) : (
                  <>
                    <b>{new Date(d).getDate()}</b> <span>{weekday.format(d)}</span>
                  </>
                )}
              </button>
            ))
          }
        </Pages>
      </div>
      {rows > 0 && (
        <div className="cal-bars scroll">
          <span className="cal-bars-name">All day</span>
          <Pages days={days} by={by}>
            {(shown) => <Bars days={shown} events={events} />}
          </Pages>
        </div>
      )}
      <div ref={scroller} className="cal-scroll scroll">
        <div className="cal-grid">
          <div className="cal-times" aria-hidden="true">
            {HOURS.slice(1).map((h) => (
              <span key={h} style={{ top: percent(h * 60) }}>
                {formatClock(clockOf(days[0]!, h * 60))}
              </span>
            ))}
            {days.includes(today) && <NowTime />}
          </div>
          {few && days.includes(today) && <NowRest />}
          <Pages days={days} by={by}>
            {(shown) =>
              shown.map((d) =>
                d === today ? (
                  <TodayColumn key={d} {...column(d)} />
                ) : (
                  <DayColumn key={d} {...column(d)} now={null} />
                ),
              )
            }
          </Pages>
        </div>
      </div>
    </div>
  )
}

/** What lasts whole days, above the hours. */
function Bars({ days, events }: { days: number[]; events: CalendarItem[] }) {
  const bars = useMemo(() => placeBars(events, days), [events, days])
  const colorOf = useEventColor()
  return bars.map((b) => (
    <button
      key={b.event.id}
      type="button"
      className={`cal-bar${b.before ? ' before' : ''}${b.after ? ' after' : ''}`}
      style={{
        ...colorOf(b.event),
        gridRow: b.row + 1,
        gridColumn: `${b.from + 1} / span ${b.days}`,
      }}
      title={hintOf(b.event)}
      onClick={() => show(b.event)}
    >
      <BarBody bar={b} />
    </button>
  ))
}

interface ColumnProps {
  day: number
  /** The time, only on the day of today. */
  now: number | null
  events: CalendarItem[]
  writable: boolean
  look: CalendarLook
  narrow: boolean
  held: Held | null
  onGrab: Grab
}

/** On its own, so the time going on renders this day and not the week. */
function TodayColumn(props: Omit<ColumnProps, 'now'>) {
  return <DayColumn {...props} now={useNow()} />
}

function DayColumn({ day, now, events, writable, look, narrow, held, onGrab }: ColumnProps) {
  const placed = useMemo(() => placeDay(events, day), [events, day])
  const colorOf = useEventColor()
  const column = useRef<HTMLDivElement>(null)
  /** What is being drawn with the mouse, in minutes. */
  const [drawn, setDrawn] = useState<{ from: number; to: number } | null>(null)
  /** Where a click makes an event, in minutes. */
  const [slot, setSlot] = useState<number | null>(null)
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => () => stop.current?.(), [])

  const minutesAt = (y: number, step: number): number => {
    const box = column.current!.getBoundingClientRect()
    const at = ((y - box.top) / box.height) * DAY_MINUTES
    return Math.max(0, Math.min(DAY_MINUTES, Math.floor(at / step) * step))
  }

  const onPointerDown = (e: PointerEvent): void => {
    if (!writable || e.button !== 0 || e.pointerType !== 'mouse') return
    if (e.target !== e.currentTarget) return
    e.preventDefault()
    const began = minutesAt(e.clientY, STEP)
    let range: { from: number; to: number } | null = null
    const move = (m: globalThis.PointerEvent): void => {
      const at = minutesAt(m.clientY, STEP)
      if (at === began && !range) return
      range = { from: Math.min(began, at), to: Math.max(began, at) + (at < began ? 0 : STEP) }
      setDrawn(range)
    }
    const end = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', end)
      stop.current = null
      setDrawn(null)
    }
    const up = (): void => {
      const half = Math.min(minutesAt(e.clientY, 30), DAY_MINUTES - look.length)
      end()
      if (range) fresh(day, range.from, Math.min(range.to, DAY_MINUTES))
      else fresh(day, half, half + look.length)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', end)
    stop.current = end
  }

  return (
    <div
      ref={column}
      className={`cal-column${now !== null ? ' today' : ''}${isWeekend(day) ? ' weekend' : ''}`}
      role="group"
      aria-label={full.format(day)}
      onPointerDown={onPointerDown}
      onPointerMove={(e) =>
        setSlot(
          writable && e.pointerType === 'mouse' && e.buttons === 0 && e.target === e.currentTarget
            ? Math.min(minutesAt(e.clientY, 30), DAY_MINUTES - look.length)
            : null,
        )
      }
      onPointerLeave={() => setSlot(null)}
      onClick={(e) => {
        // A mouse is done in onPointerDown; this is a finger.
        const kind = (e.nativeEvent as globalThis.PointerEvent).pointerType
        if (!writable || kind === 'mouse' || e.target !== e.currentTarget) return
        const from = Math.min(minutesAt(e.clientY, 30), DAY_MINUTES - look.length)
        fresh(day, from, from + look.length)
      }}
    >
      {look.work && !isWeekend(day) && (
        <>
          <i className="cal-rest" style={{ top: 0, height: percent(look.work[0]) }} />
          <i className="cal-rest" style={{ top: percent(look.work[1]), bottom: 0 }} />
        </>
      )}
      {slot !== null && !drawn && !held && (
        <div
          className="cal-slot"
          style={{ top: percent(slot), height: percent(look.length) }}
          aria-hidden="true"
        >
          <Plus size={12} /> {formatClock(clockOf(day, slot))}
        </div>
      )}
      {placed.map((p) => (
        <button
          key={p.event.id}
          type="button"
          className={classOf(p, day, look, now, held?.event.id === p.event.id)}
          style={{
            ...colorOf(p.event),
            ...acrossStyle(p),
            top: percent(p.top),
            height: percent(p.height),
          }}
          onPointerDown={(e) => onGrab(e, p, day, false)}
          title={hintOf(p.event)}
          onClick={() => show(p.event)}
        >
          <EventBody event={p.event} height={(p.height / 60) * look.hour} narrow={narrow} />
          {p.event.can_edit && p.event.end <= addDays(day, 1) && (
            <i className="cal-grip" onPointerDown={(e) => onGrab(e, p, day, true)} />
          )}
        </button>
      ))}
      {drawn && (
        <div
          className="cal-drawn"
          style={{ top: percent(drawn.from), height: percent(drawn.to - drawn.from) }}
        >
          {`${formatClock(clockOf(day, drawn.from))} to ${formatClock(clockOf(day, drawn.to))}`}
        </div>
      )}
      {held?.day === day && (
        <div
          className="cal-event cal-held"
          style={{ ...colorOf(held.event), top: percent(held.top), height: percent(held.height) }}
        >
          <b className="truncate">{titleOf(held.event)}</b>
          <span>
            {`${formatClock(clockOf(day, held.top))} to ${formatClock(clockOf(day, held.top + held.height))}`}
          </span>
        </div>
      )}
      {now !== null && dayKey(now) === dayKey(day) && (
        <div className="cal-now" style={{ top: percent(minutesOf(now)) }} aria-hidden="true" />
      )}
    </div>
  )
}

const minutesOf = (at: number): number => new Date(at).getHours() * 60 + new Date(at).getMinutes()

function classOf(
  p: Placed,
  day: number,
  look: CalendarLook,
  now: number | null,
  held: boolean,
): string {
  const at = now ?? Date.now()
  // On a low hour the time goes beside the title.
  const height = (p.height / 60) * look.hour
  return [
    'cal-event',
    height < 38 && 'short',
    height < 20 && 'tiny',
    look.dimPast && p.event.end <= at && 'past',
    now !== null && p.event.start <= at && at < p.event.end && 'now',
    p.event.can_edit && p.event.start >= day && 'free',
    held && 'held',
  ]
    .filter(Boolean)
    .join(' ')
}

/** The time now, beside the hours. */
function NowTime() {
  const now = useNow()
  return (
    <b className="cal-now-time" style={{ top: percent(minutesOf(now)) }}>
      {formatClock(now)}
    </b>
  )
}

/** The same time on the days beside today. */
function NowRest() {
  return <i className="cal-now-rest" style={{ top: percent(minutesOf(useNow())) }} />
}
