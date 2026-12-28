import type { CalendarItem } from '@/api/calendar'
import {
  byTime,
  isLong,
  isOn,
  placeBars,
  spanOf,
  startOfWeek,
  type Bar,
  type WeekShape,
} from './agenda'
import { addDays, startOfDay } from './time'

/** The days of a week that are in one month. A week in which a month begins is two of these. */
export interface WeekPart {
  days: number[]
  /** The column of the first day. */
  column: number
  /** The month begins here, and gets its name above it. */
  begins: boolean
}

/** All weeks from `back` weeks before today to as many after it. */
export function weekParts(today: number, week: WeekShape, back: number): WeekPart[] {
  const out: WeekPart[] = []
  let at = addDays(startOfWeek(today, week.first), -back * 7)
  let begins = false
  for (let i = 0; i <= back * 2; i++) {
    let part: WeekPart | undefined
    let column = 0
    for (let d = 0; d < 7; d++, at = addDays(at, 1)) {
      const date = new Date(at)
      // Also when the first is in a weekend that does not show.
      if (date.getDate() === 1) {
        begins = true
        part = undefined
      }
      if (!week.weekends && date.getDay() % 6 === 0) continue
      if (!part) {
        part = { days: [], column, begins }
        out.push(part)
        begins = false
      }
      part.days.push(at)
      column += 1
    }
  }
  return out
}

/** The part with this day, or the last one before it. */
export function partOf(parts: readonly WeekPart[], day: number): number {
  let low = 0
  let high = parts.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (parts[middle]!.days[0]! <= day) low = middle
    else high = middle - 1
  }
  return low
}

/** The heights in px. */
export interface Sizes {
  /** The name of a month. */
  name: number
  /** The number of a day. */
  head: number
  /** An event on one line, and one with its time below the title. */
  small: number
  big: number
  gap: number
  /** What the events of a day can take before they get smaller. */
  room: number
  /** The least height of a week. */
  least: number
  /** In narrow columns a title goes on below, and an event is as high as its title. */
  wrap?: { line: number; pad: number; linesOf: (title: string) => number }
}

/** An event in a day. */
export interface Item {
  event: CalendarItem
  height: number
  /** How many lines the title has. */
  lines: number
  /** Whether its time is below the title. */
  timed: boolean
}

export interface DayStack {
  items: Item[]
  /** The rows of bars above them. */
  bars: number
}
export interface PartLayout {
  bars: Bar[]
  days: DayStack[]
  height: number
}

const NOTHING: DayStack = { items: [], bars: 0 }

/** The most lines of a title, and in a day that is full. */
const LINES = 3
const LINES_FULL = 2

/** All of the title and the time, so that nobody has to open an event to know what it is. */
function wrapped(
  list: CalendarItem[],
  left: number,
  gap: number,
  wrap: NonNullable<Sizes['wrap']>,
) {
  const { line, pad, linesOf } = wrap
  const make = (most: number): Item[] =>
    list.map((event) => {
      const lines = Math.min(most, linesOf(event.title))
      const timed = !isLong(event)
      return { event, lines, timed, height: (lines + Number(timed)) * line + pad }
    })
  const items = make(LINES)
  return heightOf(items, gap) > left ? make(LINES_FULL) : items
}

const heightOf = (items: Item[], gap: number): number =>
  items.reduce((n, i) => n + i.height + gap, 0)

/** The events that a part shows, by time. */
function eventsIn(
  parts: readonly WeekPart[],
  events: readonly CalendarItem[],
): Map<WeekPart, CalendarItem[]> {
  const out = new Map<WeekPart, CalendarItem[]>()
  const add = (part: WeekPart, e: CalendarItem): void => {
    const list = out.get(part)
    if (list) list.push(e)
    else out.set(part, [e])
  }
  for (const e of [...events].sort(byTime)) {
    const [start, end] = spanOf(e)
    const day = startOfDay(start)
    let i = partOf(parts, day)
    // What ends in the night is of the day it began on.
    if (!isLong(e)) {
      if (parts[i]?.days.includes(day)) add(parts[i]!, e)
      continue
    }
    for (; i < parts.length && parts[i]!.days[0]! < end; i++)
      if (parts[i]!.days.some((d) => isOn(e, d))) add(parts[i]!, e)
  }
  return out
}

/** The last layout of each part. There are ten years of them, and a change is about one or two. */
const made = new WeakMap<
  WeekPart,
  { sizes: Sizes; events: readonly CalendarItem[]; layout: PartLayout }
>()
const EMPTY: readonly CalendarItem[] = []

/**
 * Where everything is. A week is as high as its fullest day, so that nothing is left out. A part with
 * the same events as before gives the same layout, so that it is not drawn again.
 */
export function layoutOf(
  parts: readonly WeekPart[],
  events: readonly CalendarItem[],
  sizes: Sizes,
): PartLayout[] {
  const inside = eventsIn(parts, events)
  return parts.map((part) => {
    const list = inside.get(part) ?? EMPTY
    const last = made.get(part)
    if (
      last?.sizes === sizes &&
      last.events.length === list.length &&
      last.events.every((e, i) => e === list[i])
    )
      return last.layout
    const layout = layoutPart(part, list, sizes)
    made.set(part, { sizes, events: list, layout })
    return layout
  })
}

function layoutPart(part: WeekPart, events: readonly CalendarItem[], sizes: Sizes): PartLayout {
  const { name, head, small, big, gap, room, least, wrap } = sizes
  const above = part.begins ? name : 0
  if (!events.length) return { bars: [], days: part.days.map(() => NOTHING), height: above + least }
  const all = placeBars(events, part.days)
  // What is on one day here goes with that day, where its title has more lines.
  const bars = wrap
    ? placeBars(
        all.filter((b) => b.days > 1).map((b) => b.event),
        part.days,
      )
    : all
  const timed = events.filter((e) => !isLong(e)).map((e) => ({ e, day: startOfDay(e.start) }))
  let most = 0
  const days = part.days.map((day, i): DayStack => {
    const single = wrap ? all.filter((b) => b.days === 1 && b.from === i) : []
    const list = [
      ...single.map((b) => b.event),
      ...timed.filter((t) => t.day === day).map((t) => t.e),
    ]
    const rows = bars.reduce(
      (n, b) => (b.from <= i && i < b.from + b.days ? Math.max(n, b.row + 1) : n),
      0,
    )
    const above = rows * (small + gap)
    const fits = Math.floor((room - above - list.length * (small + gap)) / (big - small))
    const items = wrap
      ? wrapped(list, room - above, gap, wrap)
      : list.map((event, n): Item => {
          const timed = n < fits
          return { event, lines: 1, timed, height: timed ? big : small }
        })
    most = Math.max(most, above + heightOf(items, gap))
    return { items, bars: rows }
  })
  return { bars, days, height: above + Math.max(least, head + most + gap * 3) }
}
