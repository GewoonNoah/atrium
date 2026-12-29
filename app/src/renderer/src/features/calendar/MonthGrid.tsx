import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CalendarItem } from '@/api/calendar'
import { usePhone } from '@/hooks/useNarrow'
import { daysOf, isWeekend, weekNumber } from '@/lib/agenda'
import type { CalendarLook } from '@/lib/calendarLook'
import {
  layoutOf,
  partOf,
  weekParts,
  type PartLayout,
  type Sizes,
  type WeekPart,
} from '@/lib/monthLayout'
import { linesIn } from '@/lib/textLines'
import { addDays, formatClock } from '@/lib/time'
import { useCalendar } from '@/store/calendar'
import { useEventColor } from './colors'
import { clickEvent, dragToDay } from './drag'
import { hintOf, MergedMark } from './merge'
import { useMarks } from './Picked'
import { titleOf } from './text'

const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short' })
const letter = new Intl.DateTimeFormat('en-GB', { weekday: 'narrow' })
const full = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
const monthName = new Intl.DateTimeFormat('en-GB', { month: 'short' })

/** How many weeks you can scroll back and ahead from today. */
const FAR = 520
/** What is there already above and below the page, in px. */
const SPARE = 600
/** A column that is narrower gives a title two lines. */
const NARROW = 110

/** How much closer the letters are in a narrow column, as in the styles. */
const TIGHT = 0.025

/** What was measured of the page. */
interface Page {
  height: number
  narrow: boolean
  font: number
  family: string
  /** How wide a day is. */
  column: number
}

/** The heights in the styles, which go along with the size of the text. */
function sizesFor({ narrow, font, family, column }: Page): Sizes {
  if (narrow) {
    // As much of the titles as there is room for: small letters, and hardly anything around them.
    const size = Math.round(font * 0.92 * 10) / 10
    const line = Math.round(size * 1.25)
    const pen = document.createElement('canvas').getContext('2d')
    if (pen) pen.font = `500 ${size}px ${family}`
    const widthOf = (text: string): number =>
      (pen?.measureText(text).width ?? text.length * size * 0.55) - text.length * size * TIGHT
    const known = new Map<string, number>()
    const linesOf = (title: string): number => {
      let lines = known.get(title)
      if (!lines)
        known.set(title, (lines = linesIn(title || 'Without a title', column - 9, widthOf)))
      return lines
    }
    return {
      name: 40,
      head: 42,
      small: line + 4,
      big: line * 2 + 4,
      gap: 2,
      room: 420,
      least: 84,
      wrap: { line, pad: 4, linesOf },
    }
  }
  const line = Math.round(font * 1.3)
  return {
    name: 44,
    head: 46,
    small: line + 6,
    big: line * 2 + 8,
    gap: 3,
    room: 230,
    least: 104,
  }
}

/**
 * The weeks under each other, as far as you scroll. A week is as high as what is in it, and a month
 * begins under its own name. The page is about the week on top.
 */
export function MonthGrid(props: {
  at: number
  today: number
  events: CalendarItem[]
  look: CalendarLook
}) {
  const { at, today, events, look } = props
  const jump = useCalendar((s) => s.jump)
  const scroller = useRef<HTMLDivElement>(null)
  const [page, setPage] = useState<Page>({
    ...{ height: 0, narrow: false, font: 12, family: 'sans-serif', column: 160 },
  })
  const parts = useMemo(() => weekParts(today, look.week, FAR), [today, look.week])
  const { narrow, font, family, column } = page
  const sizes = useMemo(
    () => sizesFor({ height: 0, narrow, font, family, column }),
    [narrow, font, family, column],
  )
  const layout = useMemo(() => layoutOf(parts, events, sizes), [parts, events, sizes])
  /** Where each part begins, and at the end how high all of it is. */
  const tops = useMemo(() => {
    const out = [0]
    for (const l of layout) out.push(out.at(-1)! + l.height)
    return out
  }, [layout])

  /** The part on top, and how much of it is scrolled past. What comes in above it moves nothing. */
  const place = useRef({ part: partOf(parts, at), past: 0 })
  const [scrolled, setScrolled] = useState(() => tops[place.current.part]!)
  /** A button is scrolling to a part. What is on the way does not count. */
  const going = useRef(false)

  const columns = look.week.weekends ? 7 : 5
  const numbers = look.weekNumbers
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const measure = (): void => {
      const height = el.clientHeight
      const column = Math.floor((el.clientWidth - (numbers ? 34 : 0)) / columns)
      const style = getComputedStyle(el)
      const next: Page = {
        height,
        narrow: column < NARROW,
        font: parseFloat(style.fontSize) || 12,
        family: style.fontFamily,
        column,
      }
      setPage((p) =>
        (Object.keys(next) as (keyof Page)[]).every((key) => p[key] === next[key]) ? p : next,
      )
    }
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [columns, numbers])

  const before = useRef({ jump, parts })
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const old = before.current
    before.current = { jump, parts }
    const jumped = old.jump !== jump
    if (jumped || old.parts !== parts) place.current = { part: partOf(parts, at), past: 0 }
    const { part, past } = place.current
    const top = Math.min(tops[part]! + past, tops.at(-1)! - el.clientHeight)
    if (Math.abs(el.scrollTop - top) < 1) return
    const near = Math.abs(el.scrollTop - top) < el.clientHeight * 2
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const smooth = jumped && old.parts === parts && near && !still
    going.current = smooth
    el.scrollTo({ top, behavior: smooth ? 'smooth' : 'instant' })
    // Scrolling changes the day as well, and that must not move the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump, parts, tops])

  /** The part at this height. */
  const partAt = (y: number): number => {
    let low = 0
    let high = parts.length - 1
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (tops[middle]! <= y) low = middle
      else high = middle - 1
    }
    return low
  }

  const onScroll = (): void => {
    const el = scroller.current
    if (!el) return
    // In steps, so that not every pixel draws the page again.
    const step = Math.round(el.scrollTop / 100) * 100
    setScrolled(step)
    if (going.current) {
      const { part, past } = place.current
      if (Math.abs(el.scrollTop - tops[part]! - past) < 2) going.current = false
      return
    }
    // One pixel of room, for screens on which a pixel is not whole.
    const part = partAt(el.scrollTop + 1)
    place.current = { part, past: el.scrollTop - tops[part]! }
    const { days } = parts[part]!
    const { at: now, passed } = useCalendar.getState()
    if (now < days[0]! || now >= addDays(days.at(-1)!, 1))
      passed(days.includes(today) ? today : days[0]!)
  }
  /** Somebody scrolls while a button was scrolling too. */
  const letGo = (): void => {
    going.current = false
  }

  const from = partAt(scrolled - SPARE)
  const to = partAt(scrolled + page.height + SPARE)
  return (
    <div
      className={`cal-month${look.weekNumbers ? ' numbered' : ''}${page.narrow ? ' narrow' : ''}`}
      style={
        {
          '--days': columns,
          '--name': `${sizes.name}px`,
          '--head': `${sizes.head}px`,
          '--small': `${sizes.small}px`,
          '--gap': `${sizes.gap}px`,
        } as React.CSSProperties
      }
    >
      <div className="cal-month-head" aria-hidden="true">
        {look.weekNumbers && <span />}
        {daysOf('week', today, look.week).map((d) => (
          <span key={d} className={isWeekend(d) ? 'weekend' : ''}>
            {(page.narrow ? letter : weekday).format(d)}
          </span>
        ))}
      </div>
      <div
        ref={scroller}
        className="cal-weeks"
        onScroll={onScroll}
        onWheel={letGo}
        onTouchStart={letGo}
      >
        <div style={{ height: tops.at(-1), paddingTop: tops[from] }}>
          {parts.slice(from, to + 1).map((part, i) => (
            <Week
              key={part.days[0]}
              part={part}
              layout={layout[from + i]!}
              today={today}
              look={look}
            />
          ))}
        </div>
      </div>
    </div>
  )
}

const Week = memo(function Week(props: {
  part: WeekPart
  layout: PartLayout
  today: number
  look: CalendarLook
}) {
  const { part, layout, today, look } = props
  const colorOf = useEventColor()
  const marksOf = useMarks()
  const now = Date.now()
  const phone = usePhone()
  /** The column of the first day. */
  const first = part.column + (look.weekNumbers ? 2 : 1)
  const past = (e: CalendarItem): string => (look.dimPast && !e.day && e.end <= now ? ' past' : '')
  // The week is there once, with the days that it begins with.
  const number = look.weekNumbers && part.column === 0 ? weekNumber(part.days) : 0
  return (
    <div className="cal-week" style={{ height: layout.height }}>
      {part.begins && (
        <h2 style={{ gridColumn: `${first} / -1` }}>{monthName.format(part.days[0]!)}</h2>
      )}
      <i
        className="cal-week-line"
        style={{
          gridColumn: `${part.begins ? first : 1} / ${part.begins ? -1 : first + part.days.length}`,
        }}
      />
      {number > 0 && (
        <button
          type="button"
          className="cal-number"
          aria-label={`Week ${number}`}
          title={`Week ${number}`}
          onClick={() => useCalendar.getState().go(part.days[0]!, 'week')}
        >
          {number}
        </button>
      )}
      {part.days.map((d, i) => {
        const { items, bars } = layout.days[i]!
        const count =
          items.length + layout.bars.filter((b) => b.from <= i && i < b.from + b.days).length
        return (
          <div
            key={d}
            data-day={d}
            className={`cal-cell${d === today ? ' today' : ''}${isWeekend(d) ? ' weekend' : ''}`}
            style={{ gridColumn: first + i }}
          >
            <button
              type="button"
              className="cal-date"
              aria-label={`${full.format(d)}, ${count} events`}
              aria-current={d === today ? 'date' : undefined}
              onClick={() => useCalendar.getState().go(d, phone ? 'two' : 'day')}
            >
              <b>{new Date(d).getDate()}</b>
            </button>
            <div style={{ paddingTop: `calc(${bars} * (var(--small) + var(--gap)))` }}>
              {items.map(({ event: e, height, lines, timed }) => (
                <button
                  key={e.id}
                  type="button"
                  className={`cal-bar cal-item${timed ? ' big' : ''}${past(e)}${marksOf(e)}`}
                  style={{ ...colorOf(e), height, '--lines': lines } as React.CSSProperties}
                  title={hintOf(e)}
                  onPointerDown={(p) => dragToDay(p, e)}
                  onClick={(c) => clickEvent(c, e)}
                >
                  <bdi>{titleOf(e)}</bdi>
                  {timed ? (
                    <span>
                      <time>{formatClock(e.start)}</time>
                      <MergedMark event={e} />
                    </span>
                  ) : (
                    <MergedMark event={e} />
                  )}
                </button>
              ))}
            </div>
          </div>
        )
      })}
      {layout.bars.map((b) => (
        <button
          key={b.event.id}
          type="button"
          className={`cal-bar cal-item cal-long${b.before ? ' before' : ''}${b.after ? ' after' : ''}${past(b.event)}${marksOf(b.event)}`}
          style={{
            ...colorOf(b.event),
            gridColumn: `${b.from + first} / span ${b.days}`,
            marginTop: `calc(var(--head) + ${b.row} * (var(--small) + var(--gap)))`,
          }}
          title={hintOf(b.event)}
          onPointerDown={(p) => dragToDay(p, b.event)}
          onClick={(c) => clickEvent(c, b.event)}
        >
          <bdi>{titleOf(b.event)}</bdi>
          <MergedMark event={b.event} />
        </button>
      ))}
    </div>
  )
})
