import { describe, expect, it } from 'vitest'
import type { Message, StreamEvent } from '@/api/types'
import { chat, contact, label, message } from '@/testing/fixtures'
import {
  applyEvent,
  applyEvents,
  emptyData,
  indexById,
  markFailed,
  omit,
  removeMessage,
  upsertMessage,
  upsertMessages,
  type DataState,
} from './reducers'

let seq = 0
const event = (type: string, data: unknown): StreamEvent => ({ seq: (seq += 1), type, data })
const apply = (state: DataState, type: string, data: unknown, now?: number): DataState =>
  applyEvent(state, event(type, data), now)

const account = {
  id: 'a1',
  network: 'whatsapp',
  display_name: 'Me',
  handle: '+31',
  state: 'connected',
} as const

describe('upsertMessage', () => {
  it('adds to an empty or missing list', () => {
    expect(upsertMessage(undefined, message('1'))).toHaveLength(1)
    expect(upsertMessage([], message('1'))).toHaveLength(1)
  })

  it('replaces a message with the same id, without duplicating', () => {
    const list = upsertMessage([message('1', { text: 'a' })], message('1', { text: 'b' }))
    expect(list.map((m) => m.text)).toEqual(['b'])
  })

  it('keeps oldest first when an older message arrives later', () => {
    let list: Message[] = []
    for (const [id, t] of [
      ['b', 20],
      ['d', 40],
      ['a', 10],
      ['c', 30],
    ] as const) {
      list = upsertMessage(list, message(id, { timestamp: t }))
    }
    expect(list.map((m) => m.id)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('keeps the order of the core for messages within the same second', () => {
    let list = upsertMessage([], message('b', { timestamp: 5, order: 1 }))
    list = upsertMessage(list, message('a', { timestamp: 5, order: 2 }))
    expect(list.map((m) => m.id)).toEqual(['b', 'a'])
  })

  it('orders messages with the same time by id when the core gives no order', () => {
    let list = upsertMessage([], message('b', { timestamp: 5 }))
    list = upsertMessage(list, message('a', { timestamp: 5 }))
    expect(list.map((m) => m.id)).toEqual(['a', 'b'])
  })

  it('swaps the optimistic message for the real one with the same client_txn_id', () => {
    const pending = message('pending:t1', {
      client_txn_id: 't1',
      status: 'pending',
      timestamp: 100,
    })
    const list = upsertMessage(
      [pending],
      message('real', { client_txn_id: 't1', status: 'sent', timestamp: 101 }),
    )
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: 'real', status: 'sent', client_txn_id: 't1' })
  })

  it('messages that are leaving stay below, in order, whatever the clock of the core says', () => {
    const leaving = (txn: string, timestamp: number): Message =>
      message(`pending:${txn}`, { client_txn_id: txn, status: 'pending', timestamp })
    let list = [leaving('t1', 100), leaving('t2', 110)]
    const order = (): (string | undefined)[] => list.map((m) => m.client_txn_id ?? m.id)
    // The first is in, with a time after that of the second.
    list = upsertMessage(list, message('r1', { client_txn_id: 't1', timestamp: 150 }))
    expect(order()).toEqual(['t1', 't2'])
    list = upsertMessage(list, message('theirs', { timestamp: 160 }))
    expect(order()).toEqual(['t1', 'theirs', 't2'])
    list = upsertMessage(list, message('r2', { client_txn_id: 't2', timestamp: 170 }))
    expect(order()).toEqual(['t1', 'theirs', 't2'])
  })

  it('keeps the transaction id when the server copy has none', () => {
    const list = upsertMessage(
      [message('1', { client_txn_id: 't1' })],
      message('1', { text: 'changed' }),
    )
    expect(list[0]?.client_txn_id).toBe('t1')
  })

  it('a late "sent" never overwrites "read"', () => {
    const list = upsertMessage([message('1', { status: 'read' })], message('1', { status: 'sent' }))
    expect(list[0]?.status).toBe('read')
  })

  it('a newer status does move forward', () => {
    expect(
      upsertMessage([message('1', { status: 'sent' })], message('1', { status: 'delivered' }))[0]
        ?.status,
    ).toBe('delivered')
  })

  it('an edit may carry an older status', () => {
    const list = upsertMessage(
      [message('1', { status: 'read' })],
      message('1', { status: 'sent', edited_at: 9, text: 'new' }),
    )
    expect(list[0]).toMatchObject({ status: 'sent', text: 'new' })
  })

  it('a message on its way can fail, one that was sent cannot', () => {
    const failed = message('1', { status: 'failed', error: 'No' })
    expect(upsertMessage([message('1', { status: 'pending' })], failed)[0]).toMatchObject({
      status: 'failed',
      error: 'No',
    })
    expect(upsertMessage([message('1', { status: 'sent' })], failed)[0]?.status).toBe('sent')
  })

  it('a failed message can be replaced by the real one', () => {
    const list = upsertMessage(
      [message('1', { status: 'failed' })],
      message('1', { status: 'sent' }),
    )
    expect(list[0]?.status).toBe('sent')
  })

  it('does not change the list it was given', () => {
    const before = [message('1')]
    const copy = structuredClone(before)
    upsertMessage(before, message('2'))
    upsertMessage(before, message('1', { text: 'x' }))
    expect(before).toEqual(copy)
  })
})

describe('upsertMessages, removeMessage, markFailed, omit, indexById', () => {
  it('keeps the chat and message objects for a single repeated delivery', () => {
    const before = { c1: [message('1', { status: 'read' })] }
    expect(upsertMessages(before, [message('1', { status: 'sent' })])).toBe(before)
    const after = upsertMessages(before, [message('1', { text: 'edited', edited_at: 9 })])
    expect(after.c1?.[0]?.text).toBe('edited')
    expect(before.c1[0]?.text).not.toBe('edited')
  })

  it('upsertMessages files messages under their chat', () => {
    const out = upsertMessages({}, [message('1', { chat_id: 'a' }), message('2', { chat_id: 'b' })])
    expect(Object.keys(out).sort()).toEqual(['a', 'b'])
  })

  it('removeMessage returns the same object when nothing matches', () => {
    const state = { c1: [message('1')] }
    expect(removeMessage(state, 'c1', 'zzz')).toBe(state)
    expect(removeMessage(state, 'other', '1')).toBe(state)
    expect(removeMessage(state, 'c1', '1')).toEqual({ c1: [] })
  })

  it('markFailed marks only the message with that transaction', () => {
    const state = {
      c1: [
        message('pending:t1', { client_txn_id: 't1', status: 'pending' }),
        message('2', { client_txn_id: 't2' }),
      ],
    }
    const out = markFailed(state, 'c1', 't1', 'No network')
    expect(out.c1?.[0]).toMatchObject({ status: 'failed', error: 'No network' })
    expect(out.c1?.[1]?.status).toBe('delivered')
    expect(markFailed(state, 'nope', 't1', 'x')).toBe(state)
    // The core has this one already, so trying it again would send it twice.
    expect(markFailed(state, 'c1', 't2', 'x').c1?.[1]?.status).toBe('delivered')
  })

  it('omit returns the same object for a missing key', () => {
    const rec = { a: 1, b: 2 }
    expect(omit(rec, 'z')).toBe(rec)
    expect(omit(rec, 'a')).toEqual({ b: 2 })
  })

  it('indexById keeps the last of equal ids', () => {
    expect(
      indexById([
        { id: 'a', v: 1 },
        { id: 'a', v: 2 },
      ]),
    ).toEqual({ a: { id: 'a', v: 2 } })
  })
})

describe('applyEvent', () => {
  it('account.updated adds and replaces', () => {
    let s = apply(emptyData, 'account.updated', account)
    s = apply(s, 'account.updated', { ...account, state: 'logged_out' })
    expect(Object.keys(s.accounts)).toEqual(['a1'])
    expect(s.accounts.a1?.state).toBe('logged_out')
  })

  it('account.removed drops the account and its chats only', () => {
    let s = apply(emptyData, 'account.updated', account)
    s = apply(s, 'chat.updated', chat('c1', { account_id: 'a1' }))
    s = apply(s, 'chat.updated', chat('c2', { account_id: 'a2' }))
    s = apply(s, 'account.removed', { id: 'a1' })
    expect(s.accounts).toEqual({})
    expect(Object.keys(s.chats)).toEqual(['c2'])
  })

  it('chat.updated and chat.removed (which also drops the messages)', () => {
    let s = apply(emptyData, 'chat.updated', chat('c1', { title: 'One' }))
    s = apply(s, 'chat.updated', chat('c1', { title: 'Renamed' }))
    s = apply(s, 'message.upserted', message('m1', { chat_id: 'c1' }))
    expect(s.chats.c1?.title).toBe('Renamed')
    s = apply(s, 'chat.removed', { id: 'c1' })
    expect(s.chats).toEqual({})
    expect(s.messages).toEqual({})
  })

  it('message.upserted ignores a duplicate delivery of the same event', () => {
    const e = event('message.upserted', message('m1', { chat_id: 'c1' }))
    const once = applyEvent(emptyData, e)
    const twice = applyEvent(once, e)
    expect(twice.messages.c1).toHaveLength(1)
  })

  it('message.upserted keeps order when events arrive out of order', () => {
    let s = emptyData
    s = apply(s, 'message.upserted', message('late', { timestamp: 300 }))
    s = apply(s, 'message.upserted', message('early', { timestamp: 100 }))
    s = apply(s, 'message.upserted', message('mid', { timestamp: 200 }))
    expect(s.messages.c1?.map((m) => m.id)).toEqual(['early', 'mid', 'late'])
  })

  it('message.removed removes one message, and nothing when unknown', () => {
    let s = apply(emptyData, 'message.upserted', message('m1'))
    s = apply(s, 'message.upserted', message('m2'))
    const after = apply(s, 'message.removed', { id: 'm1', chat_id: 'c1' })
    expect(after.messages.c1?.map((m) => m.id)).toEqual(['m2'])
    expect(apply(after, 'message.removed', { id: 'zzz', chat_id: 'c1' }).messages).toBe(
      after.messages,
    )
  })

  it('typing starts with the time of arrival and stops again', () => {
    let s = apply(emptyData, 'typing', { chat_id: 'c1', sender_name: 'Sanne', typing: true }, 777)
    expect(s.typing.c1).toEqual({ senderName: 'Sanne', at: 777 })
    s = apply(s, 'typing', { chat_id: 'c1', sender_name: 'Sanne', typing: false })
    expect(s.typing).toEqual({})
  })

  it('in a group, somebody who stops does not hide somebody else who types', () => {
    let s = apply(emptyData, 'typing', { chat_id: 'c1', sender_name: 'Sanne', typing: true })
    s = apply(s, 'typing', { chat_id: 'c1', sender_name: 'Tom', typing: false })
    expect(s.typing.c1?.senderName).toBe('Sanne')
    // The timer of the app names nobody.
    expect(apply(s, 'typing', { chat_id: 'c1', typing: false }).typing).toEqual({})
  })

  it('typing with a broken payload changes nothing', () => {
    expect(apply(emptyData, 'typing', null)).toBe(emptyData)
    expect(apply(emptyData, 'typing', 'x')).toBe(emptyData)
  })

  it('contact.updated and contact.removed', () => {
    let s = apply(emptyData, 'contact.updated', contact('p1'))
    expect(s.contacts.p1).toBeDefined()
    s = apply(s, 'contact.removed', { id: 'p1' })
    expect(s.contacts).toEqual({})
  })

  it('label.updated and label.removed', () => {
    let s = apply(emptyData, 'label.updated', label('l1'))
    s = apply(s, 'label.updated', label('l1', { name: 'Work' }))
    expect(s.labels.l1?.name).toBe('Work')
    s = apply(s, 'label.removed', { id: 'l1' })
    expect(s.labels).toEqual({})
  })

  it('reminders come and go; a fired one is gone too', () => {
    const reminder = { id: 'r1', chat_id: 'c1', at: 5, if_no_reply: false, created_at: 1 }
    let s = apply(emptyData, 'reminder.updated', reminder)
    expect(s.reminders.r1).toBeDefined()
    expect(apply(s, 'reminder.fired', { id: 'r1' }).reminders).toEqual({})
    s = apply(s, 'reminder.removed', { id: 'r1' })
    expect(s.reminders).toEqual({})
  })

  it('scheduled messages come and go', () => {
    const scheduled = {
      id: 's1',
      chat_id: 'c1',
      text: 'hi',
      send_at: 9,
      cancel_on_reply: false,
      created_at: 1,
    }
    let s = apply(emptyData, 'scheduled.updated', scheduled)
    expect(s.scheduled.s1?.text).toBe('hi')
    s = apply(s, 'scheduled.removed', { id: 's1' })
    expect(s.scheduled).toEqual({})
  })

  it('receipt is stored per chat and person, and later ones replace', () => {
    let s = apply(emptyData, 'receipt', {
      chat_id: 'c1',
      person_id: 'p1',
      name: 'A',
      read_up_to: 10,
    })
    s = apply(s, 'receipt', { chat_id: 'c1', person_id: 'p2', name: 'B', read_up_to: 20 })
    s = apply(s, 'receipt', { chat_id: 'c1', person_id: 'p1', name: 'A', read_up_to: 30 })
    expect(s.receipts.c1?.p1?.read_up_to).toBe(30)
    expect(s.receipts.c1?.p2?.read_up_to).toBe(20)
  })

  it('suggestions.updated replaces the list', () => {
    const list = [{ id: 'x', contact_ids: ['a', 'b'] as [string, string], reason: 'same name' }]
    expect(apply(emptyData, 'suggestions.updated', list).suggestions).toEqual(list)
    expect(
      apply(apply(emptyData, 'suggestions.updated', list), 'suggestions.updated', []).suggestions,
    ).toEqual([])
  })

  it('ignores hello and unknown event types', () => {
    expect(apply(emptyData, 'hello', { resync: true })).toBe(emptyData)
    expect(apply(emptyData, 'something.new', {})).toBe(emptyData)
  })

  it('never changes the state it was given', () => {
    const before = apply(emptyData, 'chat.updated', chat('c1'))
    const copy = structuredClone(before)
    apply(before, 'chat.updated', chat('c1', { title: 'x' }))
    apply(before, 'chat.removed', { id: 'c1' })
    apply(before, 'message.upserted', message('m1', { chat_id: 'c1' }))
    expect(before).toEqual(copy)
  })

  it('replaying a whole stream twice gives the same state as once', () => {
    const events = [
      event('account.updated', account),
      event('chat.updated', chat('c1')),
      event('message.upserted', message('m1', { chat_id: 'c1', timestamp: 2 })),
      event('message.upserted', message('m0', { chat_id: 'c1', timestamp: 1 })),
      event('label.updated', label('l1')),
    ]
    const once = events.reduce((s, e) => applyEvent(s, e), emptyData)
    const twice = [...events, ...events].reduce((s, e) => applyEvent(s, e), emptyData)
    expect(twice).toEqual(once)
  })
})

describe('applyEvents', () => {
  it('gives the same result as applying the events one by one', () => {
    const events = [
      event('chat.updated', chat('c1', { title: 'One' })),
      event('message.upserted', message('1', { chat_id: 'c1', text: 'a' })),
      event('chat.updated', chat('c1', { title: 'Renamed' })),
      event('message.upserted', message('2', { chat_id: 'c1', text: 'b' })),
      event('chat.updated', chat('c2')),
      event('chat.removed', { id: 'c2' }),
      event('message.upserted', message('3', { chat_id: 'c1', text: 'c' })),
    ]
    const one = events.reduce((s, e) => applyEvent(s, e), emptyData)
    expect(applyEvents(emptyData, events)).toEqual(one)
  })

  it('copies the chat list once for a whole burst', () => {
    const start = applyEvents(emptyData, [event('chat.updated', chat('c1'))])
    const burst = Array.from({ length: 500 }, (_, i) =>
      event('chat.updated', chat('c1', { unread_count: i })),
    )
    const next = applyEvents(start, burst)
    expect(next.chats.c1?.unread_count).toBe(499)
    expect(next.chats).not.toBe(start.chats)
  })
})

describe('upsertMessages for a page', () => {
  const list = [
    message('1', { chat_id: 'a', timestamp: 10 }),
    message('2', { chat_id: 'a', timestamp: 20 }),
    message('4', { chat_id: 'a', timestamp: 40, client_txn_id: 't4' }),
  ]

  it('gives back the same state when nothing changed', () => {
    const state = { a: list }
    expect(upsertMessages(state, structuredClone(list))).toBe(state)
  })

  it('does the same as one upsert after the other', () => {
    const page = [
      message('5', { chat_id: 'a', timestamp: 50 }),
      message('3', { chat_id: 'a', timestamp: 30 }),
      message('real4', { chat_id: 'a', timestamp: 41, client_txn_id: 't4' }),
      message('real4', { chat_id: 'a', timestamp: 41, text: 'edited', client_txn_id: 't4' }),
      message('1', { chat_id: 'a', timestamp: 10, text: 'changed' }),
    ]
    const out = upsertMessages({ a: list }, page).a
    expect(out).toEqual(page.reduce((l, m) => upsertMessage(l, m), list))
    expect(out?.map((m) => m.id)).toEqual(['1', '2', '3', 'real4', '5'])
    expect(out?.[1]).toBe(list[1])
  })

  it('leaves the lists of other chats alone', () => {
    const state = { a: list, b: [message('9', { chat_id: 'b' })] }
    const out = upsertMessages(state, [message('6', { chat_id: 'a', timestamp: 60 })])
    expect(out.b).toBe(state.b)
    expect(out.a).toHaveLength(4)
  })
})
