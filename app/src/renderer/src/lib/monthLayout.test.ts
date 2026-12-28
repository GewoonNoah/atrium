import { describe, expect, it } from 'vitest'
import type { CalendarItem } from '@/api/calendar'
import { dayKey } from './agenda'
import { layoutOf, partOf, weekParts } from './monthLayout'

const at = (day: number, hour = 0): number => new Date(2026, 11, day, hour).getTime()
const event = (id: string, day: number, hour: number): CalendarItem => ({
  ...{ id, calendar_id: 'c', title: id, start: at(day, hour), end: at(day, hour + 1) },
  can_edit: true,
})
const sizes = { name: 40, head: 40, small: 20, big: 50, gap: 2, room: 180, least: 100 }
const week = { first: 1, weekends: true }

describe('the weeks of the month', () => {
  it('splits a week where a month begins', () => {
    const parts = weekParts(at(28), week, 1)
    expect(parts.map((p) => [p.days.length, p.column, p.begins])).toEqual([
      [7, 0, false],
      [4, 0, false],
      [3, 4, true],
      [7, 0, false],
    ])
    expect(partOf(parts, at(30))).toBe(1)
    expect(partOf(parts, at(33))).toBe(2)
    expect(partOf(parts, at(99))).toBe(3)
  })

  it('names a month that begins in a weekend that is hidden', () => {
    // 1 August 2026 is a Saturday.
    const parts = weekParts(new Date(2026, 7, 5).getTime(), { first: 1, weekends: false }, 1)
    expect(parts.map((p) => [dayKey(p.days[0]!), p.begins])).toEqual([
      ['2026-07-27', false],
      ['2026-08-03', true],
      ['2026-08-10', false],
    ])
  })

  it('makes events small when a day is full, and the week high enough for all', () => {
    const parts = weekParts(at(28), week, 1)
    const holiday = { ...event('h', 28, 0), day: '2026-12-28', last_day: '2027-01-02' }
    const many = Array.from({ length: 12 }, (_, i) => event(`m${i}`, 30, 8 + i))
    const few = [event('a', 28, 9), event('b', 28, 10), event('c', 28, 11), event('d', 28, 12)]
    const [empty, december, january] = layoutOf(parts, [holiday, ...many, ...few], sizes)
    expect(empty!.height).toBe(100)
    expect(
      december!.days.map((d) => [d.items.length, d.items.filter((i) => i.timed).length, d.bars]),
    ).toEqual([
      [4, 2, 1],
      [0, 0, 1],
      [12, 0, 1],
      [0, 0, 1],
    ])
    expect(december!.height).toBe(40 + 13 * 22 + 6)
    expect(december!.bars[0]).toMatchObject({ days: 4, before: false, after: true })
    expect(january!.bars[0]).toMatchObject({ from: 0, days: 2, before: true, after: false })
  })

  it('lays out only the weeks in which something is different', () => {
    const parts = weekParts(at(28), week, 2)
    const events = [event('a', 22, 9), event('b', 29, 9)]
    const before = layoutOf(parts, events, sizes)
    const after = layoutOf(parts, [events[0]!, event('b', 30, 9)], sizes)
    const part = partOf(parts, at(29))
    expect(after.map((l, i) => l === before[i])).toEqual(parts.map((_, i) => i !== part))
  })

  it('gives a title in a narrow column the lines it needs, and always its time', () => {
    const parts = weekParts(at(28), week, 1)
    const wrap = { line: 14, pad: 4, linesOf: (title: string) => title.length }
    const birthday = { ...event('bb', 28, 0), day: '2026-12-28', last_day: '2026-12-28' }
    const many = Array.from({ length: 9 }, (_, i) => event('long', 30, 8 + i))
    const list = [birthday, event('a', 28, 9), event('long', 28, 10), ...many]
    const [, december] = layoutOf(parts, list, { ...sizes, wrap })
    expect(december!.bars).toEqual([])
    expect(december!.days[0]!.items.map((i) => [i.lines, i.timed, i.height])).toEqual([
      [2, false, 32],
      [1, true, 32],
      [3, true, 60],
    ])
    expect(december!.days[2]!.items.every((i) => i.lines === 2 && i.timed)).toBe(true)
    expect(december!.height).toBe(40 + 9 * (46 + 2) + 6)
  })
})
