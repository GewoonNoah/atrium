import { describe, expect, it } from 'vitest'
import type { Habit, TalkStats, YearStory } from '@/api/types'
import {
  calendarOf,
  growth,
  hoursOf,
  mostOnTop,
  networkShares,
  openers,
  quietHours,
  shade,
  telling,
  titleName,
  waiters,
} from './story'

const person = (key: string, over: Partial<TalkStats>): TalkStats =>
  ({ key, starts: 0, my_starts: 0, my_reply: 0, ...over }) as TalkStats
const habit = (name: Habit['name'], mine: number, others: number): Habit => ({ name, mine, others })

describe('the story of a year', () => {
  it('finds the quiet hours, also past midnight', () => {
    const hours = Array.from({ length: 24 }, (_, h) => (h >= 23 || h < 6 ? 0 : 20))
    expect(quietHours(hours)).toEqual({ from: 23, to: 6 })
    expect(quietHours(hours.map(() => 20))).toBeNull()
    expect(quietHours(hours.map((n) => n / 20))).toBeNull()
  })
  it('adds the weekdays up', () => {
    const week = Array.from({ length: 7 }, (_, d) => Array.from({ length: 24 }, (_, h) => d * h))
    expect(hoursOf(week)[2]).toBe(42)
  })
  it('compares with a year earlier', () => {
    expect([growth(150, 100), growth(80, 100), growth(100, 100), growth(5, 0)]).toEqual([
      50,
      -20,
      null,
      null,
    ])
  })
  it('knows who was number one most', () => {
    const top = (month: string, key: string): YearStory['tops'][number] => ({
      month,
      count: 1,
      talk: { key, title: key, group: false },
    })
    expect(mostOnTop([top('1', 'a'), top('2', 'b'), top('3', 'b')])).toMatchObject({
      months: 2,
      people: 2,
      top: { talk: { key: 'b' } },
    })
    expect(mostOnTop([])).toBeNull()
  })
  it('names who begins only when it is nearly always the same one', () => {
    const always = person('always', { starts: 20, my_starts: 18 })
    const never = person('never', { starts: 20, my_starts: 2 })
    const few = person('few', { starts: 3, my_starts: 3 })
    const both = person('both', { starts: 20, my_starts: 10 })
    expect(openers([few, never, both, always])).toEqual({ you: always, they: never })
    expect(openers([both, few])).toEqual({ you: null, they: null })
  })
  it('names who waits only when that differs', () => {
    const quick = person('quick', { my_reply: 1000 })
    const slow = person('slow', { my_reply: 9000 })
    expect(waiters([slow, person('unknown', {}), quick])).toEqual([quick, slow])
    expect(waiters([quick, person('same', { my_reply: 2000 })])).toBeNull()
  })
  it('gives the title of what tells you from the others', () => {
    expect(titleName([habit('night', 0.2, 0.05), habit('laugh', 0.3, 0.2)])).toBe('night')
    expect(titleName([habit('words', 3, 9)])).toBe('brief')
    expect(titleName([habit('words', 9, 3)])).toBe('words')
    // Fast is what stands out, not slow.
    expect(titleName([habit('reply', 60_000, 600_000)])).toBe('reply')
    expect(titleName([habit('reply', 600_000, 60_000)])).toBe('regular')
    // Twice as much of nearly nothing is nearly nothing.
    expect(telling([habit('voice', 0.02, 0.01), habit('ask', 0.21, 0.2)])).toEqual([])
    expect(titleName([habit('voice', 0.3, 0)])).toBe('voice')
  })
  it('puts every day of the year in a week from Monday', () => {
    const { weeks, most } = calendarOf(2026, [{ day: '2026-01-01', count: 8 }])
    expect(weeks.flat().filter(Boolean)).toHaveLength(365)
    // 1 January 2026 was a Thursday.
    expect(weeks[0]!.map((d) => d?.count)).toEqual([undefined, undefined, undefined, 8, 0, 0, 0])
    expect(most).toBe(8)
    expect([0, 1, 4, 8, 99].map((n) => shade(n, most))).toEqual([0, 1, 2, 4, 4])
  })
  it('divides a month over the networks, also an empty one', () => {
    const month = (total: number) => [{ month: '2026-01', total, mine: 0 }]
    const networks = [
      { network: 'whatsapp', total: 3, months: month(3) },
      { network: 'signal', total: 1, months: month(1) },
    ] as YearStory['networks']
    const months = [...month(4), { month: '2026-02', total: 0, mine: 0 }]
    expect(networkShares(networks, months).map((m) => m.shares)).toEqual([
      [0.75, 0.25],
      [0, 0],
    ])
  })
})
