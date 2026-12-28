import { describe, expect, it } from 'vitest'
import type { MailInvite, PlannedMail } from '@/api/mail'
import type { Chat, MessagePreview, Reminder, Scheduled } from '@/api/types'
import { chat, message } from '@/testing/fixtures'
import { buildConversations } from './merge'
import { agendaOf, appointmentsOf, missedOf, nothingIn, requestsOf, saidIn, todayOf } from './today'

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** A Wednesday, at noon on this computer. */
const now = new Date(2026, 5, 10, 12).getTime()
const on = (day: number, hour: number, minute = 0): number =>
  new Date(2026, 5, day, hour, minute).getTime()

const from = (id: string, is_me: boolean, ago: number, patch: Partial<Chat> = {}): Chat =>
  chat(id, {
    last_message: { sender_name: 'X', is_me, text: 'hi', timestamp: now - ago } as MessagePreview,
    ...patch,
  })
const list = (...chats: Chat[]) => buildConversations(chats, {}, now)
const ids = (chats: { chatIds: string[] }[]) => chats.map((c) => c.chatIds[0])

describe('todayOf', () => {
  it('lists who waits for an answer, the newest first, and the groups with news', () => {
    const shown = list(
      from('old', false, 20 * DAY),
      from('first', false, 2 * DAY),
      from('second', false, DAY),
      from('mine', true, 10),
      from('muted', false, 10, { muted_until: -1 }),
      from('read', false, 10, { kind: 'group' }),
      from('news', false, 10, { kind: 'group', unread_count: 3 }),
      from('named', false, 10, { kind: 'group', mentions: 1, unread_count: 2 }),
    )
    const t = todayOf({ shown, scheduled: [] }, now)
    expect(ids(t.waiting)).toEqual(['second', 'first'])
    expect(ids(t.mentioned)).toEqual(['named'])
    expect(ids(t.groups)).toEqual(['news'])
  })

  it('lets go of somebody as soon as the answer is sent, also on another network', () => {
    const shown = list(
      from('here', false, HOUR),
      from('there', false, HOUR, { contact_id: 'p1' }),
      from('other', false, DAY, { contact_id: 'p1' }),
      from('again', false, HOUR),
    )
    const sent = { here: now, other: now, again: now - DAY }
    expect(ids(todayOf({ shown, scheduled: [], sent }, now).waiting)).toEqual(['again'])
  })

  it('lets go of somebody who is done, until they write again', () => {
    const shown = list(
      from('done', false, HOUR, { done_at: now - HOUR }),
      from('again', false, HOUR, { done_at: now - DAY }),
      from('here', false, HOUR, { contact_id: 'p1', done_at: now - HOUR }),
      from('there', false, DAY, { contact_id: 'p1', done_at: now - HOUR }),
    )
    expect(ids(todayOf({ shown, scheduled: [] }, now).waiting)).toEqual(['again'])
  })

  it('lists the questions of before today that nobody answered', () => {
    const asked = (id: string, text: string, ago: number) =>
      from(id, true, ago, {
        last_message: { sender_name: 'Me', is_me: true, text, timestamp: now - ago },
      })
    const shown = list(
      asked('question', 'Are you coming? 🙂', DAY),
      asked('today', 'Are you coming?', HOUR),
      asked('told', 'I am coming.', DAY),
      asked('link', 'See https://example.com/?a=1', DAY),
    )
    expect(ids(todayOf({ shown, scheduled: [] }, now).asked)).toEqual(['question'])
  })

  it('has nothing to say without chats, and says what was not sent', () => {
    expect(nothingIn(todayOf({ shown: [], scheduled: [] }, now))).toBe(true)
    const scheduled = [{ id: 'x', send_at: 1, error: 'no' } as Scheduled]
    expect(nothingIn(todayOf({ shown: [], scheduled }, now))).toBe(false)
  })
})

describe('agendaOf', () => {
  const none = {
    reminders: [],
    scheduled: [],
    later: [],
    planned: [],
    snoozed: [],
    events: [],
    said: [],
  }

  it('puts everything in the order of the day, and the days after it apart', () => {
    const agenda = agendaOf(
      {
        ...none,
        reminders: [
          { id: 'late', at: on(9, 9) },
          { id: 'far', at: on(25, 9) },
        ] as Reminder[],
        scheduled: [
          { id: 'evening', send_at: on(10, 20) },
          { id: 'failed', send_at: on(10, 8), error: 'no' },
        ] as Scheduled[],
        later: list(from('back', false, 0, { snoozed_until: on(11, 0) })),
        planned: [
          { id: 'mail', state: 'waiting', send_at: on(10, 15) },
          { id: 'unsure', state: 'unsure', send_at: on(10, 15) },
        ] as PlannedMail[],
      },
      now,
    )
    expect(agenda.today.map((i) => i.id)).toEqual(['r:late', 'p:mail', 'm:evening'])
    expect(agenda.coming).toHaveLength(1)
    expect(agenda.coming[0]).toMatchObject({ day: on(11, 0), items: [{ type: 'chat' }] })
  })

  it('does not repeat a moment that has a reminder', () => {
    const said = [{ at: on(10, 15), message: message('m1'), text: '' }]
    const reminders = [{ id: 'r', message_id: 'm1', at: on(10, 14) } as Reminder]
    expect(agendaOf({ ...none, said }, now).today).toHaveLength(1)
    expect(agendaOf({ ...none, said, reminders }, now).today.map((i) => i.type)).toEqual([
      'reminder',
    ])
  })
})

describe('saidIn', () => {
  it('finds a moment ahead once, counted from when it was said, with its line', () => {
    const found = saidIn(
      [
        message('old', { timestamp: on(9, 10), text: 'Hi!\nSee you tomorrow at 15:00\nBye' }),
        message('new', { timestamp: on(10, 9), text: 'So today at 15:00?' }),
        message('past', { timestamp: on(8, 9), text: 'Tomorrow at 10:00' }),
        message('gone', { timestamp: on(10, 9), text: 'Today at 16:00', deleted: true }),
      ],
      now,
    )
    expect(found.map((s) => [s.message.id, s.at, s.text])).toEqual([
      ['new', on(10, 15), 'So today at 15:00?'],
    ])
  })
})

const invite = (patch: Partial<MailInvite>): MailInvite => ({
  message_id: 'm',
  mailbox_id: 'b',
  part: '1',
  kind: 'invitation',
  title: 'Planning',
  organizer: { email: 'jonas@example.com' },
  can_answer: true,
  ...patch,
})

describe('requestsOf', () => {
  const asked = (...invites: MailInvite[]) => requestsOf(invites, now).map((i) => i.start ?? i.day)
  const answer = { said: 'yes', at: 1, state: 'sent' } as const

  it('has what can still be answered, the first event on top', () => {
    const later = invite({ title: 'Later', start: on(28, 9) })
    const soon = invite({ title: 'Soon', day: '2026-06-11' })
    const over = invite({ title: 'Over', start: on(9, 9), end: on(9, 10) })
    const mine = invite({ title: 'Mine', start: on(12, 9), can_answer: false })
    const event = invite({ title: 'Ticket', start: on(12, 9), kind: 'event' })
    expect(asked(later, soon, over, mine, event)).toEqual(['2026-06-11', on(28, 9)])
  })

  it('leaves out what was answered, unless that does not count any more', () => {
    const start = on(12, 9)
    expect(asked(invite({ start, answer }))).toEqual([])
    expect(asked(invite({ start, answer: { ...answer, older: true } }))).toEqual([start])
    expect(asked(invite({ start, answer: { ...answer, state: 'unsure' } }))).toEqual([start])
  })

  it('asks once about an event, and not when it is off', () => {
    const old = invite({ start: on(11, 9) })
    expect(asked(old, old)).toEqual([on(11, 9)])
    expect(asked(invite({ kind: 'change', start: on(12, 9) }), old)).toEqual([on(12, 9)])
    // The answer to the newest mail counts, not the open question in the one before it.
    expect(asked(invite({ kind: 'change', start: on(12, 9), answer }), old)).toEqual([])
    const off = invite({ kind: 'cancelled', title: 'Canceled: Planning', start: on(11, 9) })
    expect(asked(off, old)).toEqual([])
  })
})

describe('appointmentsOf', () => {
  const times = (...invites: MailInvite[]) => appointmentsOf(invites, now).map((a) => a.at)

  it('leaves out what is over, far away or refused, and keeps what is going on', () => {
    expect(times(invite({ start: on(10, 9), end: on(10, 10) }))).toEqual([])
    expect(times(invite({ start: on(10, 11), end: on(10, 13) }))).toEqual([on(10, 11)])
    expect(times(invite({ start: on(28, 9) }))).toEqual([])
    const no = { said: 'no', at: 1, state: 'sent' } as const
    expect(times(invite({ start: on(11, 9), answer: no }))).toEqual([])
  })

  it('believes the newest mail about an event', () => {
    const old = invite({ start: on(11, 9) })
    expect(times(invite({ kind: 'change', start: on(12, 9) }), old)).toEqual([on(12, 9)])
    expect(
      times(invite({ kind: 'cancelled', title: 'Canceled: Planning', start: on(11, 9) }), old),
    ).toEqual([])
    // Two invitations with one name are two events.
    expect(times(invite({ start: on(12, 9) }), old)).toEqual([on(12, 9), on(11, 9)])
  })

  it('follows a week that repeats, without the times that are not sure', () => {
    // From Tuesday 2 June.
    const weekly = (patch = {}) =>
      invite({ start: on(2, 9), repeats: { every: 'week', interval: 1, days: ['TU'], ...patch } })
    expect(times(weekly())).toEqual([on(16, 9)])
    expect(times(weekly({ interval: 2 }))).toEqual([on(16, 9)])
    expect(times(weekly({ interval: 3 }))).toEqual([])
    expect(times(weekly({ days: ['TU', 'FR'] }))).toEqual([on(12, 9), on(16, 9)])
    expect(times(weekly({ until: '2026-06-15' }))).toEqual([])
    expect(times(weekly({ except: 1 }))).toEqual([])
    // 2, 9 and 16 June.
    expect(times(weekly({ count: 3 }))).toEqual([on(16, 9)])
    expect(times(weekly({ count: 2 }))).toEqual([])
    const daily = invite({ start: on(9, 9), repeats: { every: 'day', interval: 3 } })
    expect(times(daily)).toEqual([on(12, 9), on(15, 9)])
    const moved = invite({ kind: 'change', one_of_series: true, start: on(17, 9) })
    expect(times(moved, weekly())).toEqual([on(17, 9)])
    const off = invite({ kind: 'cancelled', one_of_series: true, start: on(16, 9) })
    expect(times(off, weekly())).toEqual([])
  })

  it('shows whole days from today on', () => {
    const [a] = appointmentsOf([invite({ day: '2026-06-09', last_day: '2026-06-11' })], now)
    expect(a).toMatchObject({ at: on(10, 0), allDay: true })
  })
})

describe('missedOf', () => {
  it('counts the calls of a chat, without what was answered since', () => {
    const call = (id: string, chat_id: string, timestamp: number) =>
      message(id, { chat_id, timestamp })
    const calls = [
      call('3', 'a', now - 1),
      call('2', 'b', now - 2),
      call('1', 'a', now - 3),
      call('0', 'c', now - 9 * DAY),
    ]
    const missed = missedOf(calls, (id) => (id === 'b' ? now : 0), now - DAY)
    expect(missed.map((m) => [m.call.id, m.count])).toEqual([['3', 2]])
  })
})
