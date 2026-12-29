import type { CalendarOverview, CalendarProvider } from '@/api/calendar'
import type { Mailbox } from '@/api/mail'

/** The calendar that belongs to an account that was just connected, to connect as well. */
export interface CalendarOffer {
  provider: CalendarProvider
  /** Not known for every account of a chat network. */
  email?: string
  /** The CalDAV server. */
  url?: string
  /** An app password that somebody just typed for the mail of the same account. */
  password?: string
}

type Place = Pick<CalendarOffer, 'provider' | 'url'>

const BY_PROVIDER: Record<string, Place> = {
  microsoft: { provider: 'microsoft' },
  outlook: { provider: 'microsoft' },
  'outlook-live': { provider: 'microsoft' },
  gmail: { provider: 'google' },
  'gmail-web': { provider: 'google' },
}

/** By the server for incoming mail. The addresses are fixed: the password goes there. */
const BY_SERVER: Record<string, Place> = {
  'imap.gmail.com': { provider: 'google' },
  'imap.mail.me.com': { provider: 'icloud' },
  'imap.fastmail.com': { provider: 'caldav', url: 'https://caldav.fastmail.com' },
  'imap.gmx.net': { provider: 'caldav', url: 'https://caldav.gmx.net' },
  'imap.web.de': { provider: 'caldav', url: 'https://caldav.web.de' },
  'imap.mail.yahoo.com': { provider: 'caldav', url: 'https://caldav.calendar.yahoo.com' },
  'imap.aol.com': { provider: 'caldav', url: 'https://caldav.aol.com' },
}

/** The calendar of a mailbox, or null when Atrium knows none. A shared mailbox has no sign-in of its own. */
export function calendarOfMailbox(
  box: Pick<Mailbox, 'provider' | 'email' | 'imap' | 'session_of'>,
  password = '',
): CalendarOffer | null {
  if (box.session_of) return null
  const place =
    box.provider === 'imap'
      ? BY_SERVER[box.imap?.host.trim().toLowerCase() ?? '']
      : BY_PROVIDER[box.provider]
  if (!place) return null
  return {
    ...place,
    email: box.email,
    ...(password && place.provider !== 'microsoft' ? { password } : {}),
  }
}

/** The calendar of an account of a chat network. Only Teams has one that Atrium can read. */
export function calendarOfNetwork(network: string, handle = ''): CalendarOffer | null {
  if (network !== 'teams') return null
  return { provider: 'microsoft', ...(/^\S+@\S+\.\S+$/.test(handle) ? { email: handle } : {}) }
}

/** Whether this calendar is there already, by itself or in Calendar by Infaris: twice shows its events twice. */
export function hasCalendar(
  overview: Pick<CalendarOverview, 'accounts' | 'calendars'>,
  offer: CalendarOffer,
): boolean {
  const email = offer.email?.toLowerCase()
  return (
    overview.accounts.some(
      (a) => a.provider === offer.provider && (!email || a.email?.toLowerCase() === email),
    ) ||
    (!!email &&
      overview.calendars.some((c) => c.group?.toLowerCase().split(' · ').slice(1).includes(email)))
  )
}
