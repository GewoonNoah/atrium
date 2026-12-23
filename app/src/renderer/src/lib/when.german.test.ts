import { describe, expect, it } from 'vitest'
import { factsIn } from './facts'
import { parseWhen } from './when'

// A Tuesday.
const now = new Date(2026, 11, 22, 15, 0).getTime()
const at = (month: number, day: number, hour: number, minute = 0, year = 2026): number =>
  new Date(year, month - 1, day, hour, minute).getTime()

describe('parseWhen in German', () => {
  it.each([
    ['morgen', at(12, 23, 9)],
    ['morgen um 14:30', at(12, 23, 14, 30)],
    ['morgen früh', at(12, 23, 9)],
    ['morgen Abend', at(12, 23, 20)],
    ['übermorgen 10 Uhr', at(12, 24, 10)],
    ['heute Abend', at(12, 22, 20)],
    ['heute 18.00 Uhr', at(12, 22, 18)],
    ['18 Uhr', at(12, 22, 18)],
    ['18 Uhr 30', at(12, 22, 18, 30)],
    ['halb 5', at(12, 23, 4, 30)],
    ['Freitag 9 Uhr', at(12, 25, 9)],
    ['am Freitag um 9 Uhr', at(12, 25, 9)],
    ['Mi 14:00', at(12, 23, 14)],
    ['So 14:00', at(12, 27, 14)],
    ['kommenden Montag', at(12, 28, 9)],
    ['nächsten Montag', at(12, 28, 9)],
    ['nächste Woche', at(12, 28, 9)],
    ['am Wochenende', at(12, 26, 9)],
    ['in 2 Stunden', at(12, 22, 17)],
    ['in einer Stunde', at(12, 22, 16)],
    ['in einer halben Stunde', at(12, 22, 15, 30)],
    ['in anderthalb Stunden', at(12, 22, 16, 30)],
    ['in 20 Minuten', at(12, 22, 15, 20)],
    ['in 3 Tagen', at(12, 25, 15)],
    ['in einem Tag', at(12, 23, 15)],
    ['in 2 Wochen', at(1, 5, 15, 0, 2027)],
    ['24. Dezember', at(12, 24, 9)],
    ['24.12.', at(12, 24, 9)],
    ['24.12.2026 18 Uhr', at(12, 24, 18)],
    ['1. März', at(3, 1, 9, 0, 2027)],
    ['5. Mai 12:00', at(5, 5, 12, 0, 2027)],
  ])('%s', (text, expected) => {
    expect(parseWhen(text, now)).toBe(expected)
  })

  it('leaves English alone', () => {
    expect(parseWhen('tomorrow 9 am', now)).toBe(at(12, 23, 9))
    expect(parseWhen('9am fri', now)).toBe(at(12, 25, 9))
    for (const text of ['irgendwann', 'halb', 'morgen etwas', 'am'])
      expect(parseWhen(text, now)).toBeNull()
  })

  it('finds a moment in a message', () => {
    const found = (text: string): unknown[] =>
      factsIn(text, now, now).map((f) => ('at' in f ? f.at : f.value))
    expect(found('Passt dir übermorgen um 10 Uhr?')).toEqual([at(12, 24, 10)])
    expect(found('Wir sehen uns Freitag um halb 8')).toEqual([at(12, 25, 7, 30)])
    expect(found('Am 24. Dezember um 18 Uhr bei uns')).toEqual([at(12, 24, 18)])
  })
})
