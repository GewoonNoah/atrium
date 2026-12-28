import type { Habit, Stats, YearStats, YearStory } from '@/api/types'
import { dateLocale, t } from './i18n'

/** A paperback novel; long enough to picture. */
export const BOOK_WORDS = 80_000
/** How fast people type on a phone, from a study with 37,000 of them (Palin and others, 2019). */
export const WORDS_A_MINUTE = 36

export const typingHours = (words: number): number => words / WORDS_A_MINUTE / 60

const weekdayLong = new Intl.DateTimeFormat(dateLocale, { weekday: 'long', timeZone: 'UTC' })
const weekdayShort = new Intl.DateTimeFormat(dateLocale, { weekday: 'short', timeZone: 'UTC' })
const monthShort = new Intl.DateTimeFormat(dateLocale, { month: 'short', timeZone: 'UTC' })
const monthNarrow = new Intl.DateTimeFormat(dateLocale, { month: 'narrow', timeZone: 'UTC' })
const momentLong = new Intl.DateTimeFormat(dateLocale, {
  day: 'numeric',
  month: 'long',
  hour: '2-digit',
  minute: '2-digit',
})
const dayLong = new Intl.DateTimeFormat(dateLocale, { day: 'numeric', month: 'long' })
const oneDigit = new Intl.NumberFormat(dateLocale, { maximumFractionDigits: 1 })

/** 1 January 2024 was a Monday. */
const weekdayDate = (weekday: number): Date => new Date(Date.UTC(2024, 0, 1 + weekday))
export const weekdayName = (weekday: number): string => weekdayLong.format(weekdayDate(weekday))
export const weekdayLetters = (weekday: number): string =>
  weekdayShort.format(weekdayDate(weekday)).replace('.', '')
export const shortMonth = (month: string): string =>
  monthShort.format(new Date(`${month}-01`)).replace('.', '')
export const monthLetter = (month: string): string => monthNarrow.format(new Date(`${month}-01`))
export const momentText = (at: number): string => momentLong.format(at)
export const dateText = (at: number): string => dayLong.format(at)
export const decimal = (n: number): string => oneDigit.format(n)
export const capital = (s: string): string => s.charAt(0).toLocaleUpperCase(dateLocale) + s.slice(1)
export const clock = (hour: number): string => `${hour % 24}:00`

/** Your messages by hour, midnight first. */
export const hoursOf = (week: number[][]): number[] =>
  Array.from({ length: 24 }, (_, hour) => week.reduce((n, day) => n + (day[hour] ?? 0), 0))

/** The longest stretch with almost no messages. It can go past midnight. */
export function quietHours(hours: number[]): { from: number; to: number } | null {
  const total = hours.reduce((a, b) => a + b, 0)
  if (total < 100) return null
  const least = total / 24 / 4
  let best = { from: 0, length: 0 }
  for (let from = 0; from < 24; from += 1) {
    let length = 0
    while (length < 24 && hours[(from + length) % 24]! < least) length += 1
    if (length > best.length) best = { from, length }
  }
  return best.length >= 3 ? { from: best.from, to: (best.from + best.length) % 24 } : null
}

/** How much more (or, below zero, less) in percent; null when that says nothing. */
export function growth(now: number, before: number): number | null {
  if (before <= 0) return null
  const percent = Math.round((now / before - 1) * 100)
  return percent === 0 ? null : percent
}

/** The person that was number one in most months. */
export function mostOnTop(
  tops: YearStory['tops'],
): { top: YearStory['tops'][number]; months: number; people: number } | null {
  const months = new Map<string, number>()
  for (const { talk } of tops) months.set(talk.key, (months.get(talk.key) ?? 0) + 1)
  const [key, count] = [...months].sort((a, b) => b[1] - a[1])[0] ?? []
  const top = tops.find(({ talk }) => talk.key === key)
  return top && count ? { top, months: count, people: months.size } : null
}

/** Who always writes first, and whom you always write first, among people you often talk to. */
export function openers(people: YearStats['people']): {
  you: YearStats['people'][number] | null
  they: YearStats['people'][number] | null
} {
  const known = people
    .filter((p) => p.starts >= 15)
    .sort((a, b) => b.my_starts / b.starts - a.my_starts / a.starts)
  const [you, they] = [known[0], known.at(-1)]
  return {
    you: you && you.my_starts / you.starts >= 0.7 ? you : null,
    they: they && they.my_starts / they.starts <= 0.3 ? they : null,
  }
}

/** Who gets your answer first and who waits longest, when that differs enough to tell. */
export function waiters(
  people: YearStats['people'],
): [YearStats['people'][number], YearStats['people'][number]] | null {
  const known = people.filter((p) => p.my_reply > 0).sort((a, b) => a.my_reply - b.my_reply)
  const [first, last] = [known[0], known.at(-1)]
  return first && last && last.my_reply >= first.my_reply * 3 ? [first, last] : null
}

export type TitleName = Habit['name'] | 'brief' | 'regular'

/** From here on a habit is one, and not a difference anybody has. */
const LEAST_RATIO = 1.25
/** A share below this is so rare that twice as much still says nothing. */
const LEAST_SHARE = 0.04
const isShare = (h: Habit): boolean => h.name !== 'words' && h.name !== 'reply'

/** How far you are from the others in a habit; 0 when it is not worth a word. */
export function distance(h: Habit): number {
  if (h.mine <= 0 || h.others <= 0) return isShare(h) && h.mine >= LEAST_SHARE ? Math.log(4) : 0
  // Answering fast is what stands out, so there less is more. Few words stand out as much as many.
  const ratio = h.name === 'reply' ? h.others / h.mine : h.mine / h.others
  const far = h.name === 'words' ? Math.max(ratio, 1 / ratio) : ratio
  if (far < LEAST_RATIO || (isShare(h) && h.mine < LEAST_SHARE)) return 0
  return Math.log(Math.min(4, far))
}

/** What tells you from the people you write with, the most telling first. */
export const telling = (habits: Habit[]): Habit[] =>
  habits.filter((h) => distance(h) > 0).sort((a, b) => distance(b) - distance(a))

export function titleName(habits: Habit[]): TitleName {
  const first = telling(habits)[0]
  if (!first) return 'regular'
  return first.name === 'words' && first.mine < first.others ? 'brief' : first.name
}

export function titleText(name: TitleName): string {
  switch (name) {
    case 'night':
      return t('Night owl')
    case 'early':
      return t('Early bird')
    case 'weekend':
      return t('Weekend writer')
    case 'words':
      return t('Storyteller')
    case 'brief':
      return t('Short and to the point')
    case 'emoji':
      return t('Emoji lover')
    case 'voice':
      return t('Radio host')
    case 'laugh':
      return t('Best audience')
    case 'ask':
      return t('Interviewer')
    case 'react':
      return t('Fan club')
    case 'starts':
      return t('Icebreaker')
    case 'ends':
      return t('Last word')
    case 'reply':
      return t('Quick responder')
    case 'regular':
      return t('All-rounder')
  }
}

/** What a habit is about, above the two bars. */
export function habitText(name: Habit['name']): string {
  switch (name) {
    case 'night':
      return t('Sent between midnight and five')
    case 'early':
      return t('Sent between five and eight in the morning')
    case 'weekend':
      return t('Sent at the weekend')
    case 'words':
      return t('Words per message')
    case 'emoji':
      return t('Messages with an emoji')
    case 'voice':
      return t('Voice messages')
    case 'laugh':
      return t('Messages with a laugh')
    case 'ask':
      return t('Messages with a question')
    case 'react':
      return t('Reactions per message of the other')
    case 'starts':
      return t('Talks begun')
    case 'ends':
      return t('Talks with the last word')
    case 'reply':
      return t('Time until an answer')
  }
}

/** The days of a year in weeks from Monday; null for the days before it began and after it ended. */
export function calendarOf(
  year: number,
  days: YearStory['days'],
): { weeks: ({ day: string; count: number } | null)[][]; most: number } {
  const known = new Map(days.map((d) => [d.day, d.count]))
  const first = new Date(Date.UTC(year, 0, 1))
  const lead = (first.getUTCDay() + 6) % 7
  const cells: ({ day: string; count: number } | null)[] = Array.from({ length: lead }, () => null)
  for (const at = first; at.getUTCFullYear() === year; at.setUTCDate(at.getUTCDate() + 1)) {
    const day = at.toISOString().slice(0, 10)
    cells.push({ day, count: known.get(day) ?? 0 })
  }
  while (cells.length % 7 > 0) cells.push(null)
  const weeks = Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7))
  // One wild day would leave the rest pale, so the colour is about most days.
  const sorted = days.map((d) => d.count).sort((a, b) => a - b)
  return { weeks, most: Math.max(1, sorted[Math.floor(sorted.length * 0.95)] ?? 1) }
}

/** 0 for nothing, 1 to 4 for more and more. */
export const shade = (count: number, most: number): number =>
  count <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((count / most) * 4)))

/** Shares of each network by month, from the first month to the last. */
export function networkShares(
  networks: YearStory['networks'],
  months: Stats['months'],
): { month: string; shares: number[] }[] {
  return months.map(({ month }) => {
    const counts = networks.map((n) => n.months.find((m) => m.month === month)?.total ?? 0)
    const total = counts.reduce((a, b) => a + b, 0)
    return { month, shares: counts.map((n) => (total > 0 ? n / total : 0)) }
  })
}
