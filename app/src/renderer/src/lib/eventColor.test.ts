import { expect, test } from 'vitest'
import type { Calendar } from '@/api/calendar'
import { colorOfEvent } from './eventColor'

const calendar = { id: 'work', color: '#ec4899' } as Calendar

test('your color for a calendar goes before the color an event came with', () => {
  expect(colorOfEvent({ color: '#6366f1' }, calendar, { work: '#dc2626' })).toBe('#dc2626')
})

test('without your choice an event keeps its own color, or gets the one of its calendar', () => {
  expect(colorOfEvent({ color: '#6366f1' }, calendar, {})).toBe('#6366f1')
  expect(colorOfEvent({ color: '#6366f1' }, calendar, { work: 'red' })).toBe('#6366f1')
  expect(colorOfEvent({}, calendar, { other: '#dc2626' })).toBe('#ec4899')
})
