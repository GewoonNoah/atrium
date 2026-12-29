import { expect, it } from 'vitest'
import type { Calendar, CalendarAccount, CalendarItem } from '@/api/calendar'
import { placesFor } from './calendarPlaces'

const calendar = (id: string, account_id: string) => ({ id, account_id }) as Calendar
const calendars = [calendar('a', 'i'), calendar('b', 'i'), calendar('c', 'g'), calendar('d', 'g')]
const accounts = [
  { id: 'i', provider: 'infaris' },
  { id: 'g', provider: 'google' },
] as CalendarAccount[]
const places = (more: Partial<CalendarItem>): string =>
  placesFor({ calendar_id: 'a', ...more } as CalendarItem, calendars, accounts)
    .map((c) => c.id)
    .join('')

it('keeps an event with guests where its guests can go along', () => {
  expect(places({})).toBe('abcd')
  expect(places({ guests: 2 })).toBe('ab')
  expect(places({ guests: 2, repeats: true })).toBe('a')
  expect(places({ guests: 2, calendar_id: 'c' })).toBe('c')
})
