import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarItem } from '@/api/calendar'
import { alertText, answersText, ownAddresses, ownAnswer } from './eventPeople'
import { keepSource, sourceOf } from './eventSource'

let stored: string | null = null
vi.stubGlobal('localStorage', {
  getItem: () => stored,
  setItem: (_: string, v: string) => (stored = v),
})

const event = (more: Partial<CalendarItem>): CalendarItem => ({
  id: 'e',
  calendar_id: 'c',
  title: 'Plan',
  start: 1,
  end: 2,
  can_edit: true,
  ...more,
})

describe('people of an event', () => {
  const own = ownAddresses(
    [{ id: 'a', provider: 'google', name: 'A', email: 'Me@example.com', state: 'connected' }],
    [
      {
        id: 'c',
        account_id: 'a',
        name: 'C',
        color: '',
        group: 'iCloud · home@example.com',
        visible: true,
        read_only: false,
      },
    ],
    [{ email: 'box@example.com' }],
  )
  it('knows who you are', () => {
    expect([...own]).toEqual(['me@example.com', 'home@example.com', 'box@example.com'])
    const people = [{ email: 'noor@example.com', organizer: true }, { email: 'HOME@example.com' }]
    expect(ownAnswer(event({ people }), own)).toBe('')
    expect(ownAnswer(event({ people, answer: 'maybe' }), own)).toBe('maybe')
    expect(ownAnswer(event({ people: [{ email: 'me@example.com', organizer: true }] }), own)).toBe(
      null,
    )
    expect(ownAnswer(event({}), own)).toBeNull()
  })
  it('does not say that you did not answer when the calendar does not tell', () => {
    const me = { email: 'me@example.com' }
    expect(ownAnswer(event({ people: [me], answers_hidden: true }), own)).toBeNull()
    const said = [{ ...me, answer: 'yes' as const }]
    expect(ownAnswer(event({ people: said, answers_hidden: true }), own)).toBe('yes')
  })
  it('counts the answers', () => {
    const people = [
      { name: 'Noor', organizer: true },
      { name: 'Sam', answer: 'yes' as const },
      { name: 'Mila', answer: 'no' as const },
      { name: 'Alex' },
      { name: 'Room', room: true, answer: 'yes' as const },
    ]
    expect(answersText(event({ people }))).toBe('1 yes, 1 no, 1 without an answer')
    expect(answersText(event({ people: [{ name: 'Alex' }] }))).toBe('')
    expect(answersText(event({ people, answers_hidden: true }))).toBe('')
  })
})

it('says when an alert goes off', () => {
  expect([0, 15, 60, 120, 90, 1440, 2880, -5].map((m) => alertText(m, false))).toEqual([
    'When it starts',
    '15 min before',
    '1 hour before',
    '2 hours before',
    '90 min before',
    '1 day before',
    '2 days before',
    '5 min after the start',
  ])
  expect([-540, 900, 2340].map((m) => alertText(m, true))).toEqual([
    'On the day at 09:00',
    'The day before at 09:00',
    '2 days before at 09:00',
  ])
})

describe('where an event came from', () => {
  beforeEach(() => (stored = null))
  it('goes along with a change', () => {
    keepSource({ type: 'mail', id: 'm1' }, { title: ' Plan', start: 5 })
    expect(sourceOf({ title: 'plan', start: 5 })).toEqual({ type: 'mail', id: 'm1' })
    keepSource(sourceOf({ title: 'plan', start: 5 }), { title: 'Other', start: 9 })
    expect(sourceOf({ title: 'Other', start: 9 })).toEqual({ type: 'mail', id: 'm1' })
    expect(sourceOf({ title: 'Other', start: 5 })).toBeUndefined()
  })
})
