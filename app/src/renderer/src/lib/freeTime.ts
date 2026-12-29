import type { CalendarItem } from '@/api/calendar'
import { isWeekend } from './agenda'
import { addDays, startOfDay } from './time'

export interface Free {
  start: number
  end: number
}

const MINUTE = 60_000
/** Free time begins on a quarter, as appointments do. */
const STEP = 15 * MINUTE

/** Whether nobody can be asked for anything else then. Whole days do not say at what time. */
const busy = (e: CalendarItem): boolean => !e.day && !e.free && e.answer !== 'no' && e.end > e.start

/**
 * The stretches of at least `length` minutes in which there is nothing, for each of these days that
 * has any. `work` is from and until when a day counts, in minutes after midnight.
 */
export function freeTime(
  events: readonly CalendarItem[],
  {
    from,
    days,
    work: [opens, closes],
    length,
    weekends,
    now,
  }: {
    from: number
    days: number
    work: [from: number, to: number]
    length: number
    weekends: boolean
    now: number
  },
): { day: number; free: Free[] }[] {
  const taken = events.filter(busy).sort((a, b) => a.start - b.start)
  const out: { day: number; free: Free[] }[] = []
  for (let i = 0; i < days; i++) {
    const day = addDays(startOfDay(from), i)
    if (!weekends && isWeekend(day)) continue
    const until = new Date(day).setHours(0, closes, 0, 0)
    let at = Math.max(new Date(day).setHours(0, opens, 0, 0), Math.ceil(now / STEP) * STEP)
    const free: Free[] = []
    const add = (end: number): void => {
      if (end - at >= length * MINUTE) free.push({ start: at, end })
    }
    for (const e of taken) {
      if (e.end <= at) continue
      if (e.start >= until) break
      add(e.start)
      at = Math.ceil(e.end / STEP) * STEP
    }
    add(until)
    if (free.length > 0) out.push({ day, free })
  }
  return out
}

/** What goes on at this time besides these. */
export const clashes = (
  events: readonly CalendarItem[],
  { start, end }: Free,
  own: ReadonlySet<string>,
): CalendarItem[] =>
  events.filter((e) => busy(e) && !own.has(e.id) && e.start < end && e.end > start)
