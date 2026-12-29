import type { CSSProperties } from 'react'
import { CalendarDays, Clock, Gift, MapPin, Repeat } from 'lucide-react'
import type { CalendarItem } from '@/api/calendar'
import type { Across, Bar, Placed } from '@/lib/agenda'
import { formatClock } from '@/lib/time'
import { MergedMark } from './merge'
import { titleOf } from './text'

const width = ({ share, steps }: Across): string =>
  `calc(${share * 100}% + ${steps} * var(--cal-nest))`

/** Where an event stands in the width of its day. */
export const acrossStyle = (p: Placed): CSSProperties => ({
  left: width(p.left),
  width: width(p.width),
})

/** The height of a line, and what is around them all, in px. */
const LINE = 16.5
const AROUND = 8

/**
 * What an event says in its box of so many px: the title, and below it the place and the time as far
 * as there is room (see .cal-event in the styles). In a `narrow` box, such as a week on a phone, the
 * title takes everything.
 */
export function EventBody({
  event: e,
  height,
  narrow,
}: {
  event: CalendarItem
  height: number
  narrow?: boolean
}) {
  const lines = Math.max(1, Math.floor((height - AROUND) / LINE))
  return (
    <>
      <b style={{ '--lines': narrow ? lines : Math.min(lines, 3) } as CSSProperties}>
        <bdi>{titleOf(e)}</bdi>
      </b>
      {!narrow && lines > 1 && e.place && (
        <span>
          <MapPin size={11} aria-hidden="true" /> <bdi>{e.place}</bdi>
        </span>
      )}
      {!narrow && (
        <span className="cal-event-time">
          <Clock size={11} aria-hidden="true" />{' '}
          {e.end > e.start
            ? `${formatClock(e.start)} – ${formatClock(e.end)}`
            : formatClock(e.start)}
        </span>
      )}
      {(e.repeats || e.merged) && !narrow && (
        <i className="cal-marks">
          <MergedMark event={e} size={11} />
          {e.repeats && <Repeat size={11} aria-label="Repeats" />}
        </i>
      )}
    </>
  )
}

const BIRTHDAY = /\b(?:birthday|b-?day|verjaardag|jarig|geburtstag|anniversaire|cumpleaños)\b/i

/** What lasts whole days: a pill with a mark in a circle. */
export function BarBody({ bar: { event: e, before } }: { bar: Bar }) {
  const Icon = BIRTHDAY.test(e.title) ? Gift : CalendarDays
  return (
    <>
      {!before && (
        <i className="cal-bar-mark" aria-hidden="true">
          <Icon size={10} strokeWidth={2.5} />
        </i>
      )}
      <bdi className="truncate">{titleOf(e)}</bdi>
      <MergedMark event={e} />
      {e.repeats && <Repeat size={11} aria-label="Repeats" />}
    </>
  )
}
