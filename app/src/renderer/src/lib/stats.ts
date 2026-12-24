import type { Stats, TalkStats } from '@/api/types'
import { dateLocale, t } from './i18n'

const whole = new Intl.NumberFormat(dateLocale)
const monthLong = new Intl.DateTimeFormat(dateLocale, { month: 'long', timeZone: 'UTC' })
const dayLong = new Intl.DateTimeFormat(dateLocale, {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})

export const num = (n: number): string => whole.format(n)
/** For a count that can only be higher. */
export const atLeast = (n: number): string =>
  n === 1 ? 'at least once' : `at least ${num(n)} times`
export const dayText = (day: string): string => (day ? dayLong.format(new Date(day)) : '')
export const monthText = (month: string): string => monthLong.format(new Date(`${month}-01`))
export const share = (part: number, total: number): number =>
  total > 0 ? Math.round((part / total) * 100) : 0

/** How long someone takes to answer: "40 s", "12 min", "3 h". */
export function replyText(ms: number): string {
  if (ms <= 0) return ''
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))} s`
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`
  return t('{0} h', Math.round(ms / 3_600_000))
}

/** "3 h 20 min" for spoken messages. */
export function lengthText(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  const hours = Math.floor(minutes / 60)
  return hours > 0 ? t('{0} h {1} min', hours, minutes % 60) : `${Math.max(1, minutes)} min`
}

/** The hour with the most messages, or -1. */
export function topIndex(counts: number[]): number {
  const most = Math.max(...counts)
  return most > 0 ? counts.indexOf(most) : -1
}

/** Messages between midnight and five in the morning. */
export const atNight = (s: Stats): number => s.hours.slice(0, 5).reduce((a, b) => a + b, 0)

/** The person with the longest row of days, when it is worth a word. */
export function longestStreak(people: TalkStats[]): TalkStats | null {
  const best = [...people].sort((a, b) => b.streak.count - a.streak.count)[0]
  return best && best.streak.count >= 3 ? best : null
}

/** Who answers you fastest, among people you talk to for real. */
export function fastest(people: TalkStats[]): TalkStats | null {
  const known = people.filter((p) => p.their_reply > 0 && p.total >= 100)
  return known.sort((a, b) => a.their_reply - b.their_reply)[0] ?? null
}

/** Every month from the first to the last, also the empty ones, so a quiet time shows as a gap. */
export function allMonths(months: Stats['months']): Stats['months'] {
  const first = months[0]?.month
  const last = months.at(-1)?.month
  if (!first || !last) return []
  const known = new Map(months.map((m) => [m.month, m]))
  const out: Stats['months'] = []
  let [year, month] = first.split('-').map(Number) as [number, number]
  for (let i = 0; i < 1200; i += 1) {
    const key = `${year}-${String(month).padStart(2, '0')}`
    out.push(known.get(key) ?? { month: key, total: 0, mine: 0 })
    if (key === last) break
    month += 1
    if (month > 12) [year, month] = [year + 1, 1]
  }
  return out
}
