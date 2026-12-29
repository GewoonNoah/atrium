import { describe, expect, it } from 'vitest'
import type { CalendarItem } from '@/api/calendar'
import { clashes, freeTime } from './freeTime'

const at = (day: number, hour = 0, minute = 0): number =>
  new Date(2026, 11, day, hour, minute).getTime()
const event = (id: string, start: number, end: number, more: Partial<CalendarItem> = {}) =>
  ({ id, calendar_id: 'c', title: id, start, end, can_edit: true, ...more }) as CalendarItem

const ask = {
  from: at(29),
  days: 1,
  work: [540, 1020] as [number, number],
  length: 60,
  weekends: false,
  now: at(28),
}
const text = (list: ReturnType<typeof freeTime>): string[] =>
  list.flatMap(({ free }) =>
    free.map(({ start, end }) => {
      const [a, b] = [new Date(start), new Date(end)]
      const clock = (d: Date): string =>
        `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
      return `${a.getDate()} ${clock(a)}-${clock(b)}`
    }),
  )

describe('freeTime', () => {
  it('gives what is left between events, also when those overlap', () => {
    const events = [
      event('a', at(29, 10), at(29, 13)),
      event('b', at(29, 11), at(29, 12)),
      event('c', at(29, 13, 30), at(29, 14, 20)),
    ]
    expect(text(freeTime(events, ask))).toEqual(['29 9:00-10:00', '29 14:30-17:00'])
  })

  it('leaves out what does not make somebody busy', () => {
    const events = [
      event('free', at(29, 9), at(29, 17), { free: true }),
      event('no', at(29, 9), at(29, 17), { answer: 'no' }),
      event('birthday', at(29), at(30), { day: '2026-12-29' }),
    ]
    expect(text(freeTime(events, ask))).toEqual(['29 9:00-17:00'])
  })

  it('begins after now, and has no full days and no weekend', () => {
    const events = [event('all', at(30, 8), at(30, 18))]
    const list = freeTime(events, { ...ask, days: 6, now: at(29, 15, 5) })
    // 1 January is a Friday, and 2 and 3 are the weekend.
    expect(text(list)).toEqual(['29 15:15-17:00', '31 9:00-17:00', '1 9:00-17:00'])
  })
})

describe('clashes', () => {
  const own = event('own', at(29, 10), at(29, 11))
  const over = event('over', at(29, 10, 30), at(29, 12))
  const moved = { start: at(29, 10, 15), end: at(29, 11, 15) }
  const ids = (list: CalendarItem[]): string[] => list.map((e) => e.id)

  it('has what overlaps with a new event, and not what only touches', () => {
    const events = [event('before', at(29, 9), at(29, 10)), over]
    expect(ids(clashes(events, { start: at(29, 10), end: at(29, 11) }, {}))).toEqual(['over'])
  })

  it('says nothing about an event that stays at its time, and does when it moves', () => {
    expect(clashes([own, over], own, {}, own)).toEqual([])
    expect(ids(clashes([own, over], moved, {}, own))).toEqual(['over'])
  })

  it('does not count the same event in another calendar', () => {
    const twin = { ...own, id: 'twin', calendar_id: 'home' }
    expect(clashes([own, twin], moved, {}, own)).toEqual([])
  })
})
