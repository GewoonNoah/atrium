/** The calendar part of the core API. Times are Unix milliseconds, days are "2026-12-28". */

import type { Http, MailRepeats } from './mail'

export type CalendarProvider = 'infaris' | 'google' | 'icloud' | 'caldav' | 'microsoft' | 'feed'

export interface CalendarAccount {
  id: string
  provider: CalendarProvider
  name: string
  email?: string
  /** The server, without what could be secret in the address. */
  host?: string
  state: 'connecting' | 'connected' | 'offline' | 'needs_sign_in'
  error?: string
  synced_at?: number
  secret_in?: 'keychain' | 'file'
}

export interface Calendar {
  id: string
  account_id: string
  name: string
  color: string
  /** Where a calendar of Calendar by Infaris comes from: "Google · me@example.com". */
  group?: string
  visible: boolean
  read_only: boolean
  primary?: boolean
}

/** The logo of an account, or of one that comes along with it: found on the site of its mail domain, or chosen by you. */
export interface CalendarLogo {
  account_id: string
  /** The `group` of the calendars that it is for. Not there for those of the account itself. */
  group?: string
  /** A small square picture as a data address. */
  logo: string
  /** For dark themes; not there when `logo` is good there too. */
  logo_dark?: string
}

export interface CalendarOverview {
  accounts: CalendarAccount[]
  calendars: Calendar[]
  /** The time of which the events are kept. */
  from: number
  to: number
  /** They are in the Cloud, or on another always-on Atrium. */
  server?: boolean
  /** The time zone in which a server counts days. */
  zone?: string
  /** It knows `rule` in a draft and can change a whole series. An older always-on Atrium does not. */
  series?: boolean
  /** Not there on an older always-on Atrium, which cannot keep logos. */
  logos?: CalendarLogo[]
}

/** Where the calendars of the app come from. */
export interface CalendarPlace {
  /** Those of the followed Atrium show. */
  there: boolean
  /** The always-on Atrium that can take the calendars of this computer. */
  name?: string
  /** What is connected on this computer. */
  here: CalendarAccount[]
}

export interface CalendarMove {
  moved: number
  left: { id: string; name: string; error: string }[]
}

export type CalendarAnswer = 'yes' | 'maybe' | 'no'

export interface CalendarPerson {
  name?: string
  email?: string
  /** Not there as long as there is no answer. */
  answer?: CalendarAnswer
  organizer?: boolean
  optional?: boolean
  room?: boolean
}

/** One event, or one time of an event that repeats. */
export interface CalendarItem {
  id: string
  calendar_id: string
  title: string
  start: number
  end: number
  /** For whole days, both included. */
  day?: string
  last_day?: string
  place?: string
  /** To join a meeting. */
  link?: string
  notes?: string
  /** When it is not the one of its calendar. */
  color?: string
  repeats?: boolean
  guests?: number
  /** At most 50; `guests` counts all. */
  people?: CalendarPerson[]
  /** Your own, for calendars that tell it apart from `people`. */
  answer?: CalendarAnswer
  /** The calendar does not tell what everybody answered, so no answer says nothing. */
  answers_hidden?: boolean
  /** Minutes before the start, and below zero after it. */
  alerts?: number[]
  rule?: MailRepeats
  tentative?: boolean
  /** It does not make you busy. */
  free?: boolean
  private?: boolean
  tags?: string[]
  /** Where the event is on the web. */
  page?: string
  /** The task in Calendar by Infaris that it is for. */
  task?: string
  /** The other calendars that show this same event. */
  also_in?: string[]
  created?: number
  changed?: number
  can_edit: boolean
  /** Only in the app: a change that is on its way, and that has to arrive before the next one. */
  saving?: boolean
  /** Only in the app: this one stands for these, which are the same in more calendars. */
  merged?: CalendarItem[]
}

/** `never` ends a series: only the time that was opened stays. */
export type CalendarRepeat = '' | 'day' | 'week' | 'month' | 'year' | 'never'

export interface CalendarDraft {
  calendar_id: string
  title: string
  start: number
  end: number
  day?: string
  last_day?: string
  place?: string
  notes?: string
  link?: string
  repeat?: CalendarRepeat
  /** Says more than `repeat`: on which days, and until when. */
  rule?: MailRepeats
  /** Such as Europe/Amsterdam. */
  zone: string
}

export interface NewCalendarAccount {
  provider: CalendarProvider
  email?: string
  username?: string
  password?: string
  url?: string
  name?: string
}

export interface CalendarSignIn {
  id: string
  url: string
  state: 'waiting' | 'done' | 'failed'
  error?: string
  account?: CalendarAccount
}

export interface CalendarMailbox {
  email: string
  name?: string
}

const enc = encodeURIComponent

/** A server does not know where the person is, and needs that for events that last whole days. */
export const ownZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone

export function calendarClient({
  get,
  post,
  put,
  patch,
  del,
}: Pick<Http, 'get' | 'post' | 'put' | 'patch' | 'del'>) {
  const account = (id: string, rest = ''): string => `/v1/calendar/accounts/${enc(id)}${rest}`
  const event = (id: string): string => `/v1/calendar/events/${enc(id)}`
  return {
    overview: () => get<CalendarOverview>('/v1/calendar'),
    /** From what Atrium keeps, so at once. */
    events: (from: number, to: number) => get<CalendarItem[]>('/v1/calendar/events', { from, to }),
    event: (id: string) => get<CalendarItem>(event(id)),
    /** Every event with these words, what comes next first. Also from this computer. */
    search: (
      query: { q?: string; from?: number; to?: number; limit?: number },
      signal?: AbortSignal,
    ) => get<CalendarItem[]>('/v1/calendar/search', query, signal),
    /** Looks at the servers now; `calendar.changed` tells when something is different. */
    refresh: () => post<void>('/v1/calendar/refresh', { zone: ownZone() }),
    place: () => get<CalendarPlace>('/v1/calendar/place'),
    /** Gives the calendars of this computer to the always-on Atrium that the app shows. */
    move: () => post<CalendarMove>('/v1/calendar/move', { zone: ownZone() }),
    show: (id: string, visible: boolean) =>
      patch<Calendar>(`/v1/calendar/calendars/${enc(id)}`, { visible }),
    /** A picture in base64 for the account that the calendar comes from; empty takes it away. */
    setLogo: (id: string, logo: string) =>
      patch<Calendar>(`/v1/calendar/calendars/${enc(id)}`, { logo }),
    /** The same key makes the event once, also when it is sent again. */
    create: (draft: CalendarDraft, key: string) =>
      post<void>('/v1/calendar/events', { ...draft, key }),
    /** Of an event that repeats only this time, or with `series` every time. With another calendar it goes there. */
    change: (id: string, draft: CalendarDraft, series = false) =>
      put<void>(`${event(id)}${series ? '?series=1' : ''}`, draft),
    remove: (id: string, series: boolean) => del(`${event(id)}${series ? '?series=1' : ''}`),

    add: (body: NewCalendarAccount) => post<CalendarAccount>('/v1/calendar/accounts', body),
    changeAccount: (id: string, body: { name?: string; password?: string }) =>
      patch<CalendarAccount>(account(id), body),
    removeAccount: (id: string) => del(account(id)),
    reconnect: (id: string) => post<CalendarAccount>(account(id, '/reconnect')),
    /** The mailboxes that somebody has in Calendar by Infaris. Only their addresses. */
    mailboxes: (id: string) => get<CalendarMailbox[]>(account(id, '/mailboxes')),
    startSignIn: (ask: { provider?: CalendarProvider; account_id?: string; email?: string }) =>
      post<CalendarSignIn>('/v1/calendar/sign-ins', ask),
    signInState: (id: string) => get<CalendarSignIn>(`/v1/calendar/sign-ins/${enc(id)}`),
    cancelSignIn: (id: string) => del(`/v1/calendar/sign-ins/${enc(id)}`),
  }
}
