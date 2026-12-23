import { dateLocale } from './i18n'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const CLOCKS = {
  '24': { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  '12': { hour: 'numeric', minute: '2-digit', hourCycle: 'h12' },
} as const

let clock = new Intl.DateTimeFormat('en-GB', CLOCKS['24'])

/** Picks 12-hour, 24-hour or whatever the computer uses ('system') for every clock time. */
export function setClockFormat(mode: 'system' | '12' | '24'): void {
  const system = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions()
  const pick = mode === 'system' ? (system.hour12 ? '12' : '24') : mode
  clock = new Intl.DateTimeFormat(pick === '12' ? 'en-US' : 'en-GB', CLOCKS[pick])
}

const weekdayShort = new Intl.DateTimeFormat('en-GB', { weekday: 'short' })
const weekdayLong = new Intl.DateTimeFormat('en-GB', { weekday: 'long' })
const dayMonth = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
const dayMonthYear = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})
const dayMonthLong = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' })
const dayMonthYearLong = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
})

export function startOfDay(ts: number): number {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** Whole calendar days between two timestamps (local time), positive when `ts` is earlier. */
export function dayDiff(ts: number, now: number): number {
  return Math.round((startOfDay(now) - startOfDay(ts)) / DAY)
}

export function formatClock(ts: number): string {
  return clock.format(ts)
}

/** Compact time for the chat list: "now", "5m", "10:44", "Yesterday", "Tue", "12 Mar". */
export function formatRelative(ts: number, now: number): string {
  const diff = now - ts
  if (diff < MINUTE) return 'now'
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)}m`
  const days = dayDiff(ts, now)
  if (days <= 0) return formatClock(ts)
  if (days === 1) return 'Yesterday'
  if (days < 7) return weekdayShort.format(ts)
  const sameYear = new Date(ts).getFullYear() === new Date(now).getFullYear()
  return (sameYear ? dayMonth : dayMonthYear).format(ts)
}

/** The day of a release: "2026-12-22" becomes "22 December 2026". */
export function releaseDate(day: string): string {
  const date = new Date(`${day}T12:00`)
  return Number.isNaN(date.getTime()) ? day : dayMonthYearLong.format(date)
}

/** When a build was made: "22 December 2026, 10:44". */
export const formatBuild = (ts: number): string =>
  `${dayMonthYearLong.format(ts)}, ${formatClock(ts)}`

/** Label for day separators: "Today", "Yesterday", "Tuesday", "12 March". */
export function formatDayLabel(ts: number, now: number): string {
  const days = dayDiff(ts, now)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 7) return weekdayLong.format(ts)
  const sameYear = new Date(ts).getFullYear() === new Date(now).getFullYear()
  return (sameYear ? dayMonthLong : dayMonthYearLong).format(ts)
}

/** "2 s", "5 min", "3 h" or "2 days": how much later something happened. */
export function formatSpan(ms: number): string {
  return ms < MINUTE ? `${Math.max(1, Math.round(ms / 1000))} s` : formatQuiet(ms)
}

/** When something happened, for a line of its own: "14:12", "yesterday 14:12", "12 March 14:12". */
export function formatMoment(ts: number, now: number): string {
  const days = dayDiff(ts, now)
  if (days <= 0) return formatClock(ts)
  return `${days === 1 ? 'yesterday' : formatDayLabel(ts, now)} ${formatClock(ts)}`
}

/** "14 min", "2 h", "3 days" for how long something has been quiet. */
export function formatQuiet(ms: number): string {
  if (ms < MINUTE) return 'a moment'
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)} min`
  if (ms < DAY) return `${Math.floor(ms / HOUR)} h`
  const days = Math.floor(ms / DAY)
  return days === 1 ? '1 day' : `${days} days`
}

const oneDigit = new Intl.NumberFormat(dateLocale, {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
  useGrouping: false,
})

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} kB`
  return `${oneDigit.format(bytes / (1024 * 1024))} MB`
}

export interface SnoozePreset {
  id: 'later-today' | 'tomorrow' | 'next-week'
  label: string
  at: number
  hint: string
}

function atHour(base: Date, hour: number): number {
  const d = new Date(base)
  d.setHours(hour, 0, 0, 0)
  return d.getTime()
}

/** Presets for "Later": in three hours (rounded to the half hour), tomorrow 09:00, next Monday 09:00. */
export function snoozePresets(now: number): SnoozePreset[] {
  const base = new Date(now)
  const halfHour = 30 * MINUTE
  let laterToday = Math.ceil((now + 3 * HOUR) / halfHour) * halfHour
  const endOfToday = atHour(base, 23) + 30 * MINUTE
  if (laterToday > endOfToday) laterToday = endOfToday

  const tomorrow = new Date(base)
  tomorrow.setDate(tomorrow.getDate() + 1)

  const nextWeek = new Date(base)
  const untilMonday = (8 - nextWeek.getDay()) % 7 || 7
  nextWeek.setDate(nextWeek.getDate() + untilMonday)

  return [
    { id: 'later-today', label: 'Later today', at: laterToday, hint: formatClock(laterToday) },
    {
      id: 'tomorrow',
      label: 'Tomorrow',
      at: atHour(tomorrow, 9),
      hint: formatClock(atHour(tomorrow, 9)),
    },
    {
      id: 'next-week',
      label: 'Next week',
      at: atHour(nextWeek, 9),
      hint: `${weekdayShort.format(atHour(nextWeek, 9))} ${formatClock(atHour(nextWeek, 9))}`,
    },
  ]
}

/** The same, to stand after "until": "15:30", "tomorrow at 09:00". */
export const formatUntil = (ts: number, now: number): string =>
  dayDiff(ts, now) >= 0 ? formatClock(ts) : formatWake(ts, now)

/** "at 15:30", "tomorrow at 09:00", "Monday at 09:00", "on 12 March at 09:00". */
export function formatWake(ts: number, now: number): string {
  const days = -dayDiff(ts, now)
  const time = formatClock(ts)
  if (days <= 0) return `at ${time}`
  if (days === 1) return `tomorrow at ${time}`
  if (days < 7) return `${weekdayLong.format(ts)} at ${time}`
  return `on ${dayMonthLong.format(ts)} at ${time}`
}
