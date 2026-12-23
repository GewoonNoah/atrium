import type { CalendarEvent } from './ipc'

/** An appointment as a calendar file (RFC 5545). */
const HOUR = 3_600_000

const stamp = (at: number): string => new Date(at).toISOString().replace(/[-:]|\.\d{3}/g, '')

const text = (value: string): string =>
  value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
    .replace(/[\\;,]/g, '\\$&')
    .replace(/\n/g, '\\n')

/** Lines are at most 75 bytes; the next piece starts with a space. */
function fold(line: string): string {
  const out: string[] = []
  let piece = ''
  let size = 0
  for (const c of line) {
    const bytes = new TextEncoder().encode(c).length
    if (size + bytes > 74) {
      out.push(piece)
      piece = ''
      size = 0
    }
    piece += c
    size += bytes
  }
  return [...out, piece].join('\r\n ')
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
const dayStamp = (day: string, plus = 0): string => {
  const at = new Date(`${day}T00:00:00Z`)
  at.setUTCDate(at.getUTCDate() + plus)
  return stamp(at.getTime()).slice(0, 8)
}

const isMoment = (value: unknown): value is number =>
  typeof value === 'number' && !Number.isNaN(new Date(value).getTime())

const isDay = (value: unknown): value is string =>
  typeof value === 'string' && DAY.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))

/** Checks what the page sent and cuts it to size. Null when it is not an appointment. */
export function readEvent(value: unknown): CalendarEvent | null {
  const e = value as Partial<CalendarEvent> | null
  if (!e || typeof e.title !== 'string' || typeof e.notes !== 'string' || !isMoment(e.start))
    return null
  if (e.end !== undefined && (!isMoment(e.end) || e.end < e.start)) return null
  if (e.place !== undefined && typeof e.place !== 'string') return null
  const { days } = e
  if (days && (!isDay(days.first) || !isDay(days.last) || days.last < days.first)) return null
  return {
    title: e.title.slice(0, 200),
    notes: e.notes.slice(0, 4000),
    start: e.start,
    ...(e.end !== undefined && { end: e.end }),
    ...(days && { days: { first: days.first, last: days.last } }),
    ...(e.place && { place: e.place.slice(0, 300) }),
  }
}

export function calendarFile(event: CalendarEvent, uid: string, now: number): string {
  const { days } = event
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Atrium//Atrium//EN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${stamp(now)}`,
    ...(days
      ? // The end is the first day after it.
        [`DTSTART;VALUE=DATE:${dayStamp(days.first)}`, `DTEND;VALUE=DATE:${dayStamp(days.last, 1)}`]
      : [`DTSTART:${stamp(event.start)}`, `DTEND:${stamp(event.end ?? event.start + HOUR)}`]),
    fold(`SUMMARY:${text(event.title)}`),
    ...(event.place ? [fold(`LOCATION:${text(event.place)}`)] : []),
    fold(`DESCRIPTION:${text(event.notes)}`),
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n')
}
