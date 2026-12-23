import { describe, expect, it } from 'vitest'
import { calendarFile, readEvent } from './ics'

const start = Date.UTC(2026, 6, 7, 8)
const event = { title: 'Lunch, at 12; ok', notes: 'a\nb', start }

describe('calendarFile', () => {
  it('takes an hour without an end', () => {
    const file = calendarFile(event, 'u', start)
    expect(file).toContain('DTSTART:20260707T080000Z\r\nDTEND:20260707T090000Z')
    expect(file).toContain('SUMMARY:Lunch\\, at 12\\; ok')
    expect(file).toContain('DESCRIPTION:a\\nb')
    expect(file).not.toContain('LOCATION')
  })
  it('has an end, a place and whole days', () => {
    expect(calendarFile({ ...event, end: start + 60_000, place: 'Room 1' }, 'u', 0)).toContain(
      'DTEND:20260707T080100Z',
    )
    const days = { first: '2026-12-30', last: '2026-12-31' }
    expect(calendarFile({ ...event, days }, 'u', 0)).toContain(
      'DTSTART;VALUE=DATE:20261230\r\nDTEND;VALUE=DATE:20270101',
    )
  })
  it('keeps a title on its own line', () => {
    const file = calendarFile({ ...event, title: 'a\r\nATTACH:file:///x' }, 'u', 0)
    expect(file).not.toMatch(/^ATTACH/m)
  })
})

describe('readEvent', () => {
  it('refuses what is not an appointment', () => {
    for (const bad of [
      null,
      {},
      { ...event, start: NaN },
      { ...event, end: start - 1 },
      { ...event, place: 4 },
      { ...event, days: { first: '2026-12-30\r\nX:1', last: '2026-12-31' } },
      { ...event, days: { first: '2026-12-31', last: '2026-12-30' } },
    ])
      expect(readEvent(bad), JSON.stringify(bad)).toBeNull()
    expect(readEvent({ ...event, extra: 1 })).toEqual(event)
  })
})
