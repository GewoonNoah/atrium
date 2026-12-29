import { describe, expect, it } from 'vitest'
import { readTyped } from './typedEvent'

const at = (day: number, hour = 0, minute = 0): number =>
  new Date(2026, 11, day, hour, minute).getTime()
const now = at(29, 9)

describe('readTyped', () => {
  it.each([
    ['Lunch with Noor tomorrow 12:30-13:30', 'Lunch with Noor', at(30, 12, 30), at(30, 13, 30)],
    ['Lunch met Noor op donderdag 12:30', 'Lunch met Noor', at(31, 12, 30), undefined],
    ['Morgen 14:00 tandarts', 'tandarts', at(30, 14), undefined],
    ['Essen mit Jan am Donnerstag um 19 Uhr', 'Essen mit Jan', at(31, 19), undefined],
  ])('reads %s', (text, title, start, until) => {
    expect(readTyped(text, now)).toMatchObject({ title, when: { at: start } })
    expect(readTyped(text, now)?.when.until).toBe(until)
  })

  it('knows a day without a time, and a place', () => {
    expect(readTyped('Beurs 31 december @ Jaarbeurs Utrecht', now)).toMatchObject({
      title: 'Beurs',
      place: 'Jaarbeurs Utrecht',
      when: { at: at(31), day: true },
    })
  })

  it.each(['Lunch', 'Tomorrow 12:30', 'Room 12', 'Mail noor@example.com'])(
    'leaves %s as it is',
    (text) => expect(readTyped(text, now)).toBeNull(),
  )
})
