import { clockMinutes, type Prefs } from './prefs'
import type { WeekShape } from './agenda'
import { ALERTS } from './eventAlerts'

export const EVENT_STYLES = ['soft', 'solid', 'outline'] as const
export type EventStyle = (typeof EVENT_STYLES)[number]

/** The height of an hour in px. */
const HOURS = { compact: 40, normal: 54, roomy: 76 } as const
export type HourSize = keyof typeof HOURS

const FIRST_DAYS = { monday: 1, sunday: 0, saturday: 6 } as const
export type FirstDay = keyof typeof FIRST_DAYS

/** How long a new event can be from the start, in minutes. */
export const LENGTHS = [15, 30, 45, 60, 90, 120] as const

/** The choices for the calendar after every stored value has been checked. */
export interface CalendarLook {
  week: WeekShape
  weekNumbers: boolean
  style: EventStyle
  hour: number
  /** The working day in minutes after midnight, or null when every hour looks the same. */
  work: [from: number, to: number] | null
  /** Minutes of a new event. */
  length: number
  dimPast: boolean
  /** Minutes before an event to tell about it, or -1. */
  alert: number
}

const known = <K extends string, V>(map: Record<K, V>, key: string, fallback: K): V =>
  map[(Object.hasOwn(map, key) ? key : fallback) as K]

export function calendarLookOf(prefs: Prefs): CalendarLook {
  const from = clockMinutes(prefs.calendarFrom)
  const to = clockMinutes(prefs.calendarTo)
  return {
    week: {
      first: known(FIRST_DAYS, prefs.calendarWeekStart, 'monday'),
      weekends: prefs.calendarWeekends,
    },
    weekNumbers: prefs.calendarWeekNumbers,
    style: EVENT_STYLES.find((s) => s === prefs.calendarStyle) ?? 'soft',
    hour: known(HOURS, prefs.calendarHour, 'normal'),
    work: from >= 0 && to > from ? [from, to] : null,
    length: LENGTHS.find((n) => n === prefs.calendarLength) ?? 60,
    dimPast: prefs.calendarDimPast,
    alert: ALERTS.find((n) => n === prefs.calendarAlert) ?? 10,
  }
}
