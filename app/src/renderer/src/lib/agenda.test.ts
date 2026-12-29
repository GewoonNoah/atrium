import { describe, expect, it } from 'vitest'
import type { Calendar, CalendarItem } from '@/api/calendar'
import type { MailInvite } from '@/api/mail'
import {
  dayKey,
  daysOf,
  eventOfInvite,
  hoursAround,
  isOn,
  monthStart,
  monthsOf,
  movedBy,
  placeBars,
  placeDay,
  shiftedBy,
  shownItems,
  startOfWeek,
  weekNumber,
} from './agenda'

const at = (day: number, hour = 0, minute = 0): number =>
  new Date(2026, 11, day, hour, minute).getTime()
const event = (id: string, start: number, end: number, more: Partial<CalendarItem> = {}) =>
  ({ id, calendar_id: 'c', title: id, start, end, can_edit: true, ...more }) as CalendarItem
const whole = (id: string, day: string, last_day = day): CalendarItem =>
  event(id, 0, 0, { day, last_day })

describe('the days on the screen', () => {
  it('starts a week on Monday', () => {
    expect(dayKey(startOfWeek(at(28, 15)))).toBe('2026-12-28')
    expect(dayKey(startOfWeek(at(27)))).toBe('2026-12-21')
  })

  it('starts on another day and leaves out the weekend', () => {
    expect(dayKey(startOfWeek(at(28, 15), 0))).toBe('2026-12-27')
    expect(dayKey(startOfWeek(at(28), 6))).toBe('2026-12-26')
    const work = daysOf('week', at(28), { first: 0, weekends: false }).map(dayKey)
    expect([work.length, work[0], work[4]]).toEqual([5, '2026-12-28', '2027-01-01'])
    expect(daysOf('month', at(15), { first: 1, weekends: false })).toHaveLength(25)
  })

  it('knows the number of a week', () => {
    const number = (day: number): number => weekNumber(daysOf('week', day))
    expect([at(28), new Date(2027, 0, 4).getTime(), at(15)].map(number)).toEqual([53, 1, 51])
    expect(weekNumber(daysOf('week', at(28), { first: 0, weekends: true }))).toBe(53)
  })

  it('shows whole weeks around a month', () => {
    const days = daysOf('month', at(15))
    expect([days.length, dayKey(days[0]!), dayKey(days.at(-1)!)]).toEqual([
      35,
      '2026-11-30',
      '2027-01-03',
    ])
  })

  it('goes from the 31st to the last day of a shorter month', () => {
    expect(dayKey(movedBy('month', new Date(2026, 0, 31).getTime(), 1))).toBe('2026-02-28')
    expect(dayKey(movedBy('week', at(28), 1))).toBe('2027-01-04')
  })

  it('shows two days and goes on after them', () => {
    expect(daysOf('two', at(29, 15)).map(dayKey)).toEqual(['2026-12-29', '2026-12-30'])
    expect(dayKey(movedBy('two', at(29), 1))).toBe('2026-12-31')
  })

  it('goes back to the begin of this month first', () => {
    expect(dayKey(monthStart(at(28), -1))).toBe('2026-12-01')
    expect(dayKey(monthStart(at(1), -1))).toBe('2026-11-01')
    expect(dayKey(monthStart(at(28), 1))).toBe('2027-01-01')
  })

  it('knows the months of a week over new year', () => {
    expect(monthsOf(at(28), at(35))).toEqual(['2026-12', '2027-01'])
    expect(monthsOf(at(1), at(32))).toEqual(['2026-12'])
    expect(monthsOf(at(1), at(2), 1)).toEqual(['2026-11', '2026-12', '2027-01'])
  })
})

describe('placeDay', () => {
  /** The place of each event: its left side and its width, as a share of the day and in steps. */
  const across = (events: CalendarItem[]): unknown[] =>
    placeDay(events, at(28)).map(({ event: e, left, width }) => [
      e.id,
      [left.share, left.steps],
      [width.share, width.steps],
    ])

  it('lays what begins later a step to the right on what goes on', () => {
    expect(
      across([
        event('work', at(28, 8), at(28, 15, 30)),
        event('trip', at(28, 9), at(28, 16)),
        event('call', at(28, 10), at(28, 10, 25)),
        event('film', at(28, 13), at(28, 14)),
        event('chores', at(28, 16), at(28, 16, 30)),
      ]),
    ).toEqual([
      ['work', [0, 0], [1, 0]],
      ['trip', [0, 1], [1, -1]],
      ['call', [0, 2], [1, -2]],
      ['film', [0, 2], [1, -2]],
      ['chores', [0, 0], [1, 0]],
    ])
  })

  it('shares the width between what begins at about the same time', () => {
    expect(
      across([
        event('a', at(28, 9), at(28, 12)),
        event('b', at(28, 9, 30), at(28, 10)),
        event('c', at(28, 10), at(28, 11)),
        event('d', at(28, 13), at(28, 14)),
      ]),
      // The place of b is free again when c begins.
    ).toEqual([
      ['a', [0, 0], [0.5, 0]],
      ['b', [0.5, 0], [0.5, 0]],
      ['c', [0.5, 0], [0.5, 0]],
      ['d', [0, 0], [1, 0]],
    ])
  })

  it('cuts an event over midnight in two', () => {
    const night = [event('n', at(28, 23), at(29, 2))]
    expect(placeDay(night, at(28))[0]).toMatchObject({ top: 1380, height: 60 })
    expect(placeDay(night, at(29))[0]).toMatchObject({ top: 0, height: 120 })
    expect(placeDay(night, at(30))).toEqual([])
  })
})

describe('placeBars', () => {
  const week = daysOf('week', at(28))

  it('keeps bars out of each other', () => {
    const bars = placeBars(
      [whole('x', '2026-12-26', '2026-12-29'), whole('y', '2026-12-29'), whole('z', '2026-12-30')],
      week,
    )
    expect(bars.map((b) => [b.event.id, b.from, b.days, b.row, b.before])).toEqual([
      ['x', 0, 2, 0, true],
      ['y', 1, 1, 1, false],
      ['z', 2, 1, 0, false],
    ])
  })

  it('leaves no empty row above a day before a long one', () => {
    const bars = placeBars(
      [whole('x', '2027-01-01', '2027-01-03'), event('a', at(28, 9), at(28, 10))],
      week,
      true,
    )
    expect(bars.map((b) => [b.event.id, b.row])).toEqual([
      ['x', 0],
      ['a', 0],
    ])
  })

  it('has what has a time once in a month', () => {
    const night = [event('n', at(28, 23), at(29, 2))]
    expect(placeBars(night, week)).toEqual([])
    expect(placeBars(night, week, true).map((b) => [b.from, b.days])).toEqual([[0, 1]])
  })
})

describe('shownItems', () => {
  const calendars = [
    { id: 'c', visible: true },
    { id: 'off', visible: false },
  ] as Calendar[]

  it('shows an event of two months once, and what was just changed', () => {
    const long = event('long', at(30), at(34))
    const list = shownItems(
      {
        '2026-12': [long, event('old', at(28, 9), at(28, 10)), event('gone', at(28), at(29))],
        '2027-01': [long, event('no', at(33), at(34), { calendar_id: 'off' })],
      },
      { old: event('old', at(28, 11), at(28, 12)), gone: null },
      calendars,
      at(28),
      at(35),
    )
    expect(list.map((e) => [e.id, e.start])).toEqual([
      ['long', at(30)],
      ['old', at(28, 11)],
    ])
  })

  it('has whole days on their day', () => {
    expect(isOn(whole('w', '2026-12-28'), at(28))).toBe(true)
    expect(isOn(whole('w', '2026-12-28'), at(29))).toBe(false)
    expect(isOn(event('moment', at(28), at(28)), at(28))).toBe(true)
  })
})

describe('eventOfInvite', () => {
  const invite = (more: Partial<MailInvite>): MailInvite =>
    ({ message_id: 'm', kind: 'answer', title: 'Visit', can_answer: false, ...more }) as MailInvite
  const events = [
    event('Other', at(13, 14), at(13, 15)),
    event('visit ', at(13, 14), at(13, 15)),
    whole('Visit', '2026-12-13'),
  ]

  it('finds the event with the same title and start', () => {
    expect(eventOfInvite(events, invite({ start: at(13, 14) }))).toBe(events[1])
    expect(eventOfInvite(events, invite({ day: '2026-12-13' }))).toBe(events[2])
  })

  it('finds nothing at another time, or without one', () => {
    expect(eventOfInvite(events, invite({ start: at(13, 15) }))).toBeUndefined()
    expect(eventOfInvite(events, invite({ start: at(13) }))).toBeUndefined()
    expect(eventOfInvite(events, invite({}))).toBeUndefined()
  })
})

describe('the hours around an event', () => {
  const around = (from: number, to: number): number[] => hoursAround(event('e', from, to), at(28))

  it('has an hour before and after it', () => {
    expect(around(at(28, 20), at(28, 21))).toEqual([19, 22])
    expect(around(at(28, 9, 30), at(28, 9, 45))).toEqual([8, 11])
  })

  it('stays in the day, and shows the begin of a long one', () => {
    expect(around(at(28, 0, 15), at(28, 1))).toEqual([0, 2])
    expect(around(at(28, 23), at(29, 1))).toEqual([22, 24])
    expect(around(at(28, 9), at(28, 17))).toEqual([8, 13])
  })
})

describe('moving to another day', () => {
  it('keeps the time on the clock and the length', () => {
    const e = event('a', at(28, 10, 10), at(28, 11))
    expect(shiftedBy(e, 4)).toEqual({ start: at(32, 10, 10), end: at(32, 11) })
    expect(shiftedBy(e, -1, 65)).toEqual({ start: at(27, 11, 15), end: at(27, 12, 5) })
    // Summer time begins on 29 March 2026.
    const march = (day: number, hour: number): number => new Date(2026, 2, day, hour).getTime()
    const moved = shiftedBy(event('b', march(28, 9), march(28, 10)), 1)
    expect(moved).toEqual({ start: march(29, 9), end: march(29, 10) })
  })

  it('moves whole days by days only', () => {
    expect(shiftedBy(whole('w', '2026-12-30', '2026-12-31'), 1, 90)).toEqual({
      ...{ start: at(31), end: at(33) },
      ...{ day: '2026-12-31', last_day: '2027-01-01' },
    })
  })
})
