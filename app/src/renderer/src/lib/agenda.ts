import type { Calendar, CalendarItem } from '@/api/calendar'
import type { MailInvite } from '@/api/mail'
import { dayOf } from './invite'
import { addDays, startOfDay } from './time'

export const CALENDAR_VIEWS = ['day', 'two', 'week', 'month', 'list'] as const
export type CalendarView = (typeof CALENDAR_VIEWS)[number]

const pad = (n: number): string => String(n).padStart(2, '0')
/** "2026-12-28", the day here. */
export function dayKey(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
/** "2026-12" */
export const monthKey = (at: number): string => dayKey(at).slice(0, 7)

const firstOfMonth = (at: number, by = 0): number => {
  const d = new Date(at)
  return new Date(d.getFullYear(), d.getMonth() + by, 1).getTime()
}

/** When a month starts and ends. */
export function monthSpan(key: string): [from: number, to: number] {
  const [year, month] = key.split('-').map(Number)
  return [new Date(year!, month! - 1, 1).getTime(), new Date(year!, month!, 1).getTime()]
}

/** The months that a time is in, with some around it. */
export function monthsOf(from: number, to: number, around = 0): string[] {
  const out: string[] = []
  const end = firstOfMonth(to - 1, around)
  for (let at = firstOfMonth(from, -around); at <= end; at = firstOfMonth(at, 1))
    out.push(monthKey(at))
  return out
}

export interface WeekShape {
  /** The day a week starts on: 1 is Monday, 0 Sunday and 6 Saturday. */
  first: number
  weekends: boolean
}
const PLAIN_WEEK: WeekShape = { first: 1, weekends: true }

export function startOfWeek(at: number, first = PLAIN_WEEK.first): number {
  const day = startOfDay(at)
  return addDays(day, -((new Date(day).getDay() + 7 - first) % 7))
}

export const isWeekend = (day: number): boolean => new Date(day).getDay() % 6 === 0

/** The number of the week that most of these days are in: week 1 has the first Thursday. */
export function weekNumber(days: number[]): number {
  const thursday = new Date(days.find((d) => new Date(d).getDay() === 4) ?? days[0]!)
  const first = new Date(thursday.getFullYear(), 0, 1)
  // Rounded, for the hour that summer time takes.
  return Math.floor(Math.round((thursday.getTime() - first.getTime()) / 86_400_000) / 7) + 1
}

/** How many days the list looks ahead. */
export const LIST_DAYS = 30

/** The days that are on the screen. */
export function daysOf(view: CalendarView, at: number, week = PLAIN_WEEK): number[] {
  const count = (from: number, n: number): number[] =>
    Array.from({ length: n }, (_, i) => addDays(from, i))
  const weeks = (from: number, n: number): number[] =>
    count(from, n * 7).filter((d) => week.weekends || !isWeekend(d))
  if (view === 'day') return [startOfDay(at)]
  if (view === 'two') return count(startOfDay(at), 2)
  if (view === 'week') return weeks(startOfWeek(at, week.first), 1)
  if (view === 'list') return count(startOfDay(at), LIST_DAYS)
  const first = startOfWeek(firstOfMonth(at), week.first)
  const end = firstOfMonth(at, 1)
  let rows = 4
  while (addDays(first, rows * 7) < end) rows += 1
  return weeks(first, rows)
}

/** The same place in the period before or after this one. */
export function movedBy(view: CalendarView, at: number, by: -1 | 1): number {
  if (view === 'day') return addDays(at, by)
  if (view === 'two') return addDays(at, by * 2)
  if (view === 'week') return addDays(at, by * 7)
  if (view === 'list') return addDays(at, by * LIST_DAYS)
  const d = new Date(at)
  const last = new Date(d.getFullYear(), d.getMonth() + by + 1, 0).getDate()
  return new Date(d.getFullYear(), d.getMonth() + by, Math.min(d.getDate(), last)).getTime()
}

/** Where a month begins: back first goes to the begin of this one. */
export function monthStart(at: number, by: -1 | 1): number {
  const first = firstOfMonth(at)
  return by < 0 && startOfDay(at) > first ? first : firstOfMonth(at, by)
}

const HOUR = 3_600_000
/** Whole days, and what takes longer than one, stand above the hours. */
export const isLong = (e: CalendarItem): boolean => !!e.day || e.end - e.start >= 24 * HOUR

/** When it is here. Whole days are days, whatever the time zone. */
export function spanOf(e: CalendarItem): [start: number, end: number] {
  return e.day ? [dayOf(e.day), addDays(dayOf(e.last_day || e.day), 1)] : [e.start, e.end]
}

/** When an event is, as a change of it says that. */
export type Moment = Pick<CalendarItem, 'start' | 'end' | 'day' | 'last_day'>

/** So many days on, at the same time on the clock, and then so many minutes. Whole days only go by days. */
export function shiftedBy(e: CalendarItem, days: number, minutes = 0): Moment {
  if (e.day) {
    const [start, end] = spanOf(e).map((at) => addDays(at, days)) as [number, number]
    return { start, end, day: dayKey(start), last_day: dayKey(addDays(end, -1)) }
  }
  const d = new Date(addDays(e.start, days))
  const start = d.setMinutes(d.getMinutes() + minutes)
  return { start, end: start + e.end - e.start }
}

export function isOn(e: CalendarItem, day: number): boolean {
  const [start, end] = spanOf(e)
  return start < addDays(day, 1) && (end > day || (end === start && start >= day))
}

/** Whole days first, then by time; of what starts together the longest first. */
export function byTime(a: CalendarItem, b: CalendarItem): number {
  const [as, ae] = spanOf(a)
  const [bs, be] = spanOf(b)
  return (
    Number(isLong(b)) - Number(isLong(a)) ||
    as - bs ||
    be - ae ||
    a.title.localeCompare(b.title) ||
    a.id.localeCompare(b.id)
  )
}

/** A part of the width of a day: `share` of all of it, and then `steps` to the right or left. */
export interface Across {
  share: number
  steps: number
}

export interface Placed {
  event: CalendarItem
  /** In minutes on the clock of that day. */
  top: number
  height: number
  left: Across
  width: Across
}

/** The least that an event takes, so that its title can be read. */
const SHORTEST = 24

const minutes = (at: number, day: number): number => {
  if (at <= day) return 0
  if (at >= addDays(day, 1)) return 24 * 60
  // On the clock, so that a day of 23 or 25 hours has everything beside its own hour.
  const d = new Date(at)
  return d.getHours() * 60 + d.getMinutes()
}

/** What begins within this many minutes of another one would lie over its title. */
const TITLE = 40

/** Events that share a width, each in a column. They lie on `on`, or on the day itself. */
interface Row {
  on: { row: Row; column: number } | null
  /** When each column is free again. */
  ends: number[]
}

/**
 * Lays out the events of one day as Apple does. What begins later lies on what goes on already, a
 * step to the right, so that the title below it can still be read. What begins at about the same
 * time shares the width.
 */
export function placeDay(events: readonly CalendarItem[], day: number): Placed[] {
  const list = events.filter((e) => !isLong(e) && isOn(e, day)).sort(byTime)
  const out: { event: CalendarItem; top: number; height: number; row: Row; column: number }[] = []
  for (const event of list) {
    const top = Math.min(minutes(event.start, day), 24 * 60 - SHORTEST)
    const height = Math.max(minutes(event.end, day) - top, SHORTEST)
    // The last one that still goes on is the one on top.
    const below = out.findLast((p) => p.top + p.height > top)
    let row = below?.row
    let column = row?.ends.findIndex((end) => end <= top) ?? 0
    if (below && row && column < 0 && top - below.top < TITLE) column = row.ends.length
    if (!row || column < 0) {
      row = { on: below ? { row: below.row, column: below.column } : null, ends: [] }
      column = 0
    }
    row.ends[column] = top + height
    out.push({ event, top, height, row, column })
  }
  const across = (row: Row, column: number): Pick<Placed, 'left' | 'width'> => {
    const box = row.on && across(row.on.row, row.on.column)
    const n = row.ends.length
    const share = (box?.width.share ?? 1) / n
    const steps = ((box?.width.steps ?? 0) - (box ? 1 : 0)) / n
    return {
      left: {
        share: (box?.left.share ?? 0) + share * column,
        steps: (box ? box.left.steps + 1 : 0) + steps * column,
      },
      width: { share, steps },
    }
  }
  return out.map(({ event, top, height, row, column }) => ({
    event,
    top,
    height,
    ...across(row, column),
  }))
}

/** The most hours that the part of a day around an event shows. */
const GLANCE = 5

/** The hours to show around an event: one before it and one after, and of a long one the begin. */
export function hoursAround(event: CalendarItem, day: number): [from: number, to: number] {
  const from = Math.max(0, Math.floor(minutes(event.start, day) / 60) - 1)
  const to = Math.min(24, Math.ceil(minutes(event.end, day) / 60) + 1)
  return [from, Math.min(to, from + GLANCE)]
}

export interface Bar {
  event: CalendarItem
  /** The first day of these on which it is, and on how many. */
  from: number
  days: number
  row: number
  /** It began before, or goes on after these days. */
  before: boolean
  after: boolean
}

/** The bars of what takes whole days, in rows without overlap. `all` also takes in what has a time. */
export function placeBars(events: readonly CalendarItem[], days: number[], all = false): Bar[] {
  const first = days[0]!
  const end = addDays(days.at(-1)!, 1)
  /** For each row, which days are taken. */
  const rows: boolean[][] = []
  const out: Bar[] = []
  for (const event of [...events].sort(byTime)) {
    if (!all && !isLong(event)) continue
    const on = days.flatMap((d, i) => (isOn(event, d) ? [i] : []))
    if (on.length === 0) continue
    const from = on[0]!
    // What ends in the night is of the day it began on.
    const count = isLong(event) ? on.length : 1
    if (!isLong(event) && event.start < days[from]!) continue
    let row = rows.findIndex((taken) => !taken.slice(from, from + count).includes(true))
    if (row < 0) row = rows.push(days.map(() => false)) - 1
    rows[row]!.fill(true, from, from + count)
    const [start, stop] = spanOf(event)
    out.push({ event, from, days: count, row, before: start < first, after: stop > end })
  }
  return out
}

/** Titles and moments that are the same: an invitation in the mail is in the calendar as well. */
export const sameKey = (title: string, at: number): string => `${title.trim().toLowerCase()}\n${at}`

/** The event of an invitation, when it is in the calendar. */
export function eventOfInvite(
  events: readonly CalendarItem[],
  i: MailInvite,
): CalendarItem | undefined {
  const at = i.day ? dayOf(i.day) : i.start
  if (!at) return undefined
  const key = sameKey(i.title, at)
  return events.find((e) => !!e.day === !!i.day && sameKey(e.title, spanOf(e)[0]) === key)
}

/** What is in the calendars that are shown, each event once. */
export function shownItems(
  months: Record<string, CalendarItem[]>,
  waiting: Record<string, CalendarItem | null>,
  calendars: readonly Calendar[],
  from: number,
  to: number,
): CalendarItem[] {
  const shown = new Set(calendars.filter((c) => c.visible).map((c) => c.id))
  const out = new Map<string, CalendarItem>()
  const add = (e: CalendarItem): void => {
    const [start, end] = spanOf(e)
    if (shown.has(e.calendar_id) && start < to && Math.max(end, start + 1) > from) out.set(e.id, e)
  }
  for (const key of monthsOf(from, to))
    for (const e of months[key] ?? []) if (!(e.id in waiting)) add(e)
  for (const e of Object.values(waiting)) if (e) add(e)
  return [...out.values()].sort(byTime)
}
