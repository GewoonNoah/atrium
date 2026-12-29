import { describe, expect, it } from 'vitest'
import type { Calendar, CalendarAccount } from '@/api/calendar'
import { calendarOfMailbox, calendarOfNetwork, hasCalendar } from './calendarOffer'

const imap = (host: string) => ({ host, port: 993, security: 'tls' as const })
const email = 'me@example.com'

describe('the calendar that belongs to an account', () => {
  it('knows it by the kind of mailbox', () => {
    for (const provider of ['microsoft', 'outlook', 'outlook-live'])
      expect(calendarOfMailbox({ provider, email })).toEqual({ provider: 'microsoft', email })
    for (const provider of ['gmail', 'gmail-web'])
      expect(calendarOfMailbox({ provider, email })).toEqual({ provider: 'google', email })
    expect(calendarOfMailbox({ provider: 'owa', email })).toBeNull()
  })

  it('knows it by the mail server, and takes the password along', () => {
    expect(
      calendarOfMailbox({ provider: 'imap', email, imap: imap('IMAP.mail.me.com') }, 'pw'),
    ).toEqual({ provider: 'icloud', email, password: 'pw' })
    expect(
      calendarOfMailbox({ provider: 'imap', email, imap: imap('imap.fastmail.com') })?.url,
    ).toBe('https://caldav.fastmail.com')
    expect(
      calendarOfMailbox({ provider: 'imap', email, imap: imap('imap.example.com') }, 'pw'),
    ).toBeNull()
  })

  it('offers nothing for a shared mailbox', () => {
    expect(calendarOfMailbox({ provider: 'microsoft', email, session_of: 'm1' })).toBeNull()
  })

  it('knows Teams, with the address only when it is one', () => {
    expect(calendarOfNetwork('teams', email)).toEqual({ provider: 'microsoft', email })
    expect(calendarOfNetwork('teams', 'live:me')).toEqual({ provider: 'microsoft' })
    expect(calendarOfNetwork('whatsapp', email)).toBeNull()
  })
})

describe('a calendar that is there already', () => {
  const account = { id: 'a', provider: 'microsoft', name: 'Outlook', email: 'Me@example.com' }
  const accounts = [{ ...account, state: 'connected' } as CalendarAccount]
  const offer = { provider: 'microsoft', email } as const

  it('is found by its address', () => {
    expect(hasCalendar({ accounts, calendars: [] }, offer)).toBe(true)
    expect(hasCalendar({ accounts, calendars: [] }, { ...offer, email: 'b@example.com' })).toBe(
      false,
    )
    expect(hasCalendar({ accounts, calendars: [] }, { ...offer, provider: 'google' })).toBe(false)
  })

  it('counts any of the same kind when the address is not known', () => {
    expect(hasCalendar({ accounts, calendars: [] }, { provider: 'microsoft' })).toBe(true)
    expect(hasCalendar({ accounts: [], calendars: [] }, { provider: 'microsoft' })).toBe(false)
  })

  it('is found in Calendar by Infaris', () => {
    const calendars = [{ id: 'c', group: `Outlook · ${email}` } as Calendar]
    expect(hasCalendar({ accounts: [], calendars }, offer)).toBe(true)
    expect(hasCalendar({ accounts: [], calendars }, { ...offer, email: 'e@example.com' })).toBe(
      false,
    )
  })
})
