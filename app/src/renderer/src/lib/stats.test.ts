import { describe, expect, it } from 'vitest'
import type { Stats, TalkStats } from '@/api/types'
import {
  allMonths,
  atLeast,
  atNight,
  fastest,
  longestStreak,
  num,
  replyText,
  share,
  topIndex,
} from './stats'

const person = (over: Partial<TalkStats>): TalkStats =>
  ({ total: 200, their_reply: 0, streak: { day: '', count: 0 }, ...over }) as TalkStats

describe('stats', () => {
  it('fills quiet months, also over New Year', () => {
    const list = allMonths([
      { month: '2025-11', total: 5, mine: 1 },
      { month: '2026-02', total: 2, mine: 2 },
    ])
    expect(list.map((m) => [m.month, m.total])).toEqual([
      ['2025-11', 5],
      ['2025-12', 0],
      ['2026-01', 0],
      ['2026-02', 2],
    ])
    expect(allMonths([])).toEqual([])
  })
  it('writes how long an answer takes', () => {
    expect([0, 400, 40_000, 720_000, 3 * 3_600_000].map(replyText)).toEqual([
      '',
      '1 s',
      '40 s',
      '12 min',
      '3 h',
    ])
  })
  it('finds the top hour, the night and shares', () => {
    const hours = Array.from({ length: 24 }, (_, i) => (i === 21 ? 9 : i < 5 ? 1 : 0))
    expect(topIndex(hours)).toBe(21)
    expect(topIndex([0, 0])).toBe(-1)
    expect(atNight({ hours } as Stats)).toBe(5)
    expect([share(1, 3), share(0, 0)]).toEqual([33, 0])
  })
  it('names the fastest and the longest streak only when they mean something', () => {
    const a = person({ key: 'a', their_reply: 5000, streak: { day: 'x', count: 9 } })
    const b = person({ key: 'b', their_reply: 1000, total: 20, streak: { day: 'x', count: 2 } })
    expect(fastest([b, a])).toBe(a)
    expect(longestStreak([b, a])).toBe(a)
    expect(longestStreak([b])).toBeNull()
    expect(fastest([b])).toBeNull()
  })
  it('says that a count can only be higher', () => {
    expect([atLeast(1), atLeast(1234)]).toEqual(['at least once', `at least ${num(1234)} times`])
  })
})
