import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Tick } from '@/components/Tick'
import { monthKey } from '@/lib/agenda'
import { useCalendar } from '@/store/calendar'

const short = new Intl.DateTimeFormat('en-GB', { month: 'short' })
const long = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' })

/** How many years you can scroll back and ahead. The month goes a little further, so each one opens. */
const FAR = 9
/** The heights in px, which the styles take from here. Every month has room for six weeks. */
const NAME = 56
const MONTH = 178
const YEAR = NAME + 4 * MONTH

/**
 * The years under each other, with three months beside each other. A month opens when you tap it. The
 * name of the year stays on top while you scroll through it.
 */
export function YearGrid(props: { at: number; today: number; first: number }) {
  const { at, today, first } = props
  const jump = useCalendar((s) => s.jump)
  const scroller = useRef<HTMLDivElement>(null)
  const since = new Date(today).getFullYear() - FAR
  /** The year on top, counted from the first one. */
  const [top, setTop] = useState(() => new Date(at).getFullYear() - since)

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const date = new Date(at)
    const begin = (date.getFullYear() - since) * YEAR
    const row = NAME + (Math.floor(date.getMonth() / 3) + 1) * MONTH
    // From the begin of the year, or further when its month would be behind the buttons at the bottom.
    const room = el.clientHeight - parseFloat(getComputedStyle(el).paddingBottom)
    el.scrollTop = begin + Math.max(0, row - room)
  }, [jump, at, since])

  const from = Math.max(0, top - 1)
  const to = Math.min(FAR * 2, top + 2)
  return (
    <div
      ref={scroller}
      className="cal-years"
      style={{ '--name': `${NAME}px`, '--month': `${MONTH}px` } as CSSProperties}
      onScroll={(e) => setTop(Math.max(0, Math.floor(e.currentTarget.scrollTop / YEAR)))}
    >
      <div style={{ height: (FAR * 2 + 1) * YEAR, paddingTop: from * YEAR }}>
        {Array.from({ length: to - from + 1 }, (_, i) => (
          <Year key={since + from + i} year={since + from + i} today={today} first={first} />
        ))}
      </div>
    </div>
  )
}

const Year = memo(function Year(props: { year: number; today: number; first: number }) {
  const { year, today, first } = props
  const months = useMemo(
    () => Array.from({ length: 12 }, (_, m) => new Date(year, m, 1).getTime()),
    [year],
  )
  return (
    <section className="cal-year" aria-label={String(year)}>
      <h2>{year}</h2>
      {months.map((month, m) => {
        const now = monthKey(month) === monthKey(today)
        const column = ((new Date(month).getDay() + 7 - first) % 7) + 1
        return (
          <button
            key={month}
            type="button"
            className={now ? 'now' : undefined}
            aria-label={long.format(month)}
            aria-current={now ? 'date' : undefined}
            onClick={() => useCalendar.getState().go(now ? today : month, 'month')}
          >
            <b>{short.format(month)}</b>
            <span className="cal-year-days" aria-hidden="true">
              {Array.from({ length: new Date(year, m + 1, 0).getDate() }, (_, d) => (
                <i
                  key={d}
                  className={now && d + 1 === new Date(today).getDate() ? 'today' : undefined}
                  style={d === 0 ? { gridColumnStart: column } : undefined}
                >
                  {d + 1}
                </i>
              ))}
            </span>
            <Tick />
          </button>
        )
      })}
    </section>
  )
})
