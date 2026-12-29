import { describe, expect, it } from 'vitest'
import type { Calendar, CalendarAccount } from '@/api/calendar'
import { logoOf, sourcesOf } from './calendarSources'

const account = { id: 'a', provider: 'infaris', name: 'Calendar', state: 'connected' } as const
const calendar = (id: string, group?: string, account_id = 'a'): Calendar => ({
  ...{ id, account_id, name: id, color: '#2563eb', group, visible: true, read_only: false },
})
const of = (calendars: Calendar[]): unknown => {
  const { own, sources } = sourcesOf(account satisfies CalendarAccount, calendars)
  return {
    own: own.map((c) => c.id),
    sources: sources.map((s) => [s.provider, s.email, s.calendars.map((c) => c.id)]),
  }
}

describe('sourcesOf', () => {
  it('lists every account that comes along, once and in order', () => {
    expect(
      of([
        calendar('1', 'Google · me@work.example'),
        calendar('2', 'iCloud · me@home.example'),
        calendar('3', 'Google · me@work.example'),
        calendar('4', 'Google · me@home.example'),
        calendar('5', 'Google · other@home.example', 'b'),
      ]),
    ).toEqual({
      own: [],
      sources: [
        ['Google', 'me@work.example', ['1', '3']],
        ['iCloud', 'me@home.example', ['2']],
        ['Google', 'me@home.example', ['4']],
      ],
    })
  })

  it('keeps the calendars of the account itself apart', () => {
    expect(of([calendar('1'), calendar('2', 'Infaris'), calendar('3', 'CalDAV')])).toEqual({
      own: ['1', '2'],
      sources: [['CalDAV', undefined, ['3']]],
    })
  })
})

describe('logoOf', () => {
  const logos = [
    { account_id: 'a', logo: 'own' },
    { account_id: 'a', group: 'Google · me@work.example', logo: 'work' },
  ]
  it('finds the logo of an account and of what comes along with it', () => {
    expect(logoOf(logos, 'a')?.logo).toBe('own')
    expect(logoOf(logos, 'a', 'Infaris')?.logo).toBe('own')
    expect(logoOf(logos, 'a', 'Google · me@work.example')?.logo).toBe('work')
    expect(logoOf(logos, 'a', 'Google · me@home.example')).toBeUndefined()
    expect(logoOf(logos, 'b')).toBeUndefined()
    expect(logoOf(undefined, 'a')).toBeUndefined()
  })
})
