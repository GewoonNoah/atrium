import { describe, expect, it } from 'vitest'
import { calendarLookOf } from './calendarLook'
import { defaultPrefs } from './prefs'

describe('calendarLookOf', () => {
  it('gives the look of the settings', () => {
    const look = calendarLookOf({
      ...defaultPrefs,
      calendarWeekStart: 'sunday',
      calendarWeekends: false,
      calendarStyle: 'solid',
      calendarFrom: '08:30',
    })
    expect(look).toMatchObject({
      week: { first: 0, weekends: false },
      style: 'solid',
      work: [510, 1020],
      length: 60,
    })
  })

  it('falls back when a stored value is damaged', () => {
    const look = calendarLookOf({
      ...defaultPrefs,
      calendarWeekStart: 'constructor',
      calendarStyle: 'x',
      calendarHour: '',
      calendarFrom: '18:00',
      calendarTo: '09:00',
      calendarLength: -5,
    })
    expect(look).toEqual({ ...calendarLookOf(defaultPrefs), work: null })
  })
})
