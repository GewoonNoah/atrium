import type { MailRepeats } from '@/api/mail'
import { dayKey } from './agenda'
import { dayOf } from './invite'
import { addDays } from './time'

/** How an event repeats, as somebody fills it in. */

/**
 * `keep` is a series of which Atrium does not know the rule, and `other` one with a rule that is too
 * special to show. Those only change when somebody chooses something else.
 */
export type Every = '' | 'day' | 'week' | 'month' | 'year' | 'other' | 'keep'
/** On day 14, on the second Tuesday, on the last Tuesday, or on the last day. */
export type Monthly = 'day' | 'nth' | 'last' | 'end'

export interface RepeatForm {
  every: Every
  interval: number
  /** "MO", "TU"; the day of the event always counts. */
  days: string[]
  monthly: Monthly
  ends: 'never' | 'until' | 'count'
  until: string
  count: number
}

const CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
export const MOST_TIMES = 999

/** The days of a week that begins on this day, 0 for Sunday. */
export const weekFrom = (first: number): string[] => [
  ...CODES.slice(first),
  ...CODES.slice(0, first),
]

const at = (day: string): Date => new Date(dayOf(day))
export const codeOf = (day: string): string => CODES[at(day).getDay()] ?? 'MO'
const nthOf = (day: string): number => Math.ceil(at(day).getDate() / 7)
const goesOut = (day: string, by: number): boolean =>
  new Date(addDays(dayOf(day), by)).getMonth() !== at(day).getMonth()

/** The ways in which a month can have this day again. */
export function monthlyOf(day: string): Monthly[] {
  const out: Monthly[] = ['day']
  if (nthOf(day) < 5) out.push('nth')
  if (goesOut(day, 7)) out.push('last')
  if (goesOut(day, 1)) out.push('end')
  return out
}

/** Half a year on: a guess that shows where to fill in the day. */
const laterThan = (day: string): string => {
  const d = at(day)
  return dayKey(new Date(d.getFullYear(), d.getMonth() + 6, d.getDate()).getTime())
}

export function formOf(rule: MailRepeats | undefined, day: string, repeats = !!rule): RepeatForm {
  const monthly = rule?.nth
    ? rule.nth < 0
      ? 'last'
      : 'nth'
    : rule?.month_day === -1
      ? 'end'
      : 'day'
  return {
    every: rule?.every ?? (repeats ? 'keep' : ''),
    interval: rule?.interval || 1,
    days: rule?.every === 'week' && rule.days?.length ? rule.days : [codeOf(day)],
    monthly,
    ends: rule?.until ? 'until' : rule?.count ? 'count' : 'never',
    until: rule?.until ?? laterThan(day),
    count: rule?.count ?? 10,
  }
}

/** The rule of a form. Null when it does not repeat, or when nothing is known about it. */
export function ruleOf(form: RepeatForm, day: string): MailRepeats | null {
  if (!form.every || form.every === 'keep') return null
  const end =
    form.ends === 'until'
      ? { until: form.until }
      : form.ends === 'count'
        ? { count: form.count }
        : {}
  if (form.every === 'other') return { every: 'other', interval: 1, ...end }
  const own = codeOf(day)
  const base = { every: form.every, interval: form.interval, ...end }
  switch (form.every) {
    case 'week':
      return { ...base, days: weekFrom(1).filter((d) => d === own || form.days.includes(d)) }
    case 'month':
      if (form.monthly === 'nth') return { ...base, days: [own], nth: nthOf(day) }
      if (form.monthly === 'last') return { ...base, days: [own], nth: -1 }
      return { ...base, month_day: form.monthly === 'end' ? -1 : at(day).getDate() }
  }
  return base
}

/**
 * The form when the event goes to another day. All days of a series that is there go along; in a new
 * one only the day of the event itself, because the others were chosen just now.
 */
export function moveForm(form: RepeatForm, from: string, to: string, series: boolean): RepeatForm {
  const by = Math.round((dayOf(to) - dayOf(from)) / 86_400_000)
  if (!by) return form
  const own = codeOf(from)
  const days = form.days.map((d) =>
    series ? (CODES[(((CODES.indexOf(d) + by) % 7) + 7) % 7] ?? d) : d === own ? codeOf(to) : d,
  )
  const can = monthlyOf(to)
  return {
    ...form,
    days: [...new Set(days)],
    monthly: can.includes(form.monthly) ? form.monthly : (can.at(-1) ?? 'day'),
    until: series || form.until < to ? dayKey(addDays(dayOf(form.until), by)) : form.until,
  }
}

/** What is wrong with it, or null. */
export function problemOf(form: RepeatForm, day: string): string | null {
  if (!form.every || form.every === 'keep') return null
  if (!(form.interval >= 1 && form.interval <= MOST_TIMES))
    return 'Fill in how often the event repeats'
  if (form.ends === 'until' && !(form.until >= '1900'))
    return 'Fill in until when the event repeats'
  if (form.ends === 'until' && form.until < day) return 'The event stops repeating before it starts'
  if (form.ends === 'count' && !(form.count >= 1 && form.count <= MOST_TIMES))
    return 'Fill in how many times the event repeats'
  return null
}
