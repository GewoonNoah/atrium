import { expect, it } from 'vitest'
import { chat, contact } from '@/testing/fixtures'
import { chatList } from '@/lib/chatList'
import { buildConversations } from '@/lib/merge'
import { statusChatIds } from '@/lib/status'
import { applyEvent, applyEvents, emptyData, indexById } from './reducers'
import { allConversations, conversationByKey } from './selectors'

it('reuses the order until a mute or snooze ends, including in a merged chat', () => {
  const state = {
    chats: {
      a: chat('a', { contact_id: 'p', muted_until: 30, snoozed_until: 40 }),
      b: chat('b', { contact_id: 'p', muted_until: 20, snoozed_until: 25 }),
    },
    contacts: { p: contact('p') },
  }
  const first = allConversations(state, 10)
  expect(first).toHaveLength(1)
  expect(first[0]).toMatchObject({ muted: true, snoozedUntil: 25 })
  expect(allConversations(state, 19)).toBe(first)
  expect(allConversations(state, 20)[0]).toMatchObject({ muted: false, snoozedUntil: 25 })
  expect(allConversations(state, 25)[0]?.snoozedUntil).toBeNull()
  // The clock used by the inbox can be a tick behind a keyboard shortcut.
  expect(allConversations(state, 15)[0]).toMatchObject({ muted: true, snoozedUntil: 25 })
})

it('updates the order and titles when chats or contacts change', () => {
  const a = chat('a', { contact_id: 'p', last_activity_at: 1 })
  const b = chat('b', { last_activity_at: 2 })
  const state = { chats: { a, b }, contacts: { p: contact('p') } }
  expect(allConversations(state, 10)[0]?.key).toBe('chat:b')
  const chats = { a: { ...a, pinned: true }, b }
  expect(allConversations({ ...state, chats }, 10)[0]?.key).toBe('c:p')
  const contacts = { p: contact('p', 'New name') }
  expect(allConversations({ chats, contacts }, 10)[0]?.title).toBe('New name')
})

it('updates several members in one frame without changing the previous inbox', () => {
  const a = chat('a', { contact_id: 'p', last_activity_at: 20 })
  const b = chat('b', { contact_id: 'p', last_activity_at: 10 })
  const c = chat('c', { last_activity_at: 30 })
  const state = { ...emptyData, chats: { a, b, c }, contacts: { p: contact('p') } }
  const first = allConversations(state, 1)
  const next = applyEvents(state, [
    { type: 'chat.updated', seq: 1, data: { ...a, unread_count: 2 } },
    {
      type: 'chats.updated',
      seq: 2,
      data: { chats: [{ ...b, last_activity_at: 35, mentions: 1 }] },
    },
  ])
  const after = allConversations(next, 1)
  expect(after[0]).toMatchObject({ chatIds: ['b', 'a'], unread: 2, mentions: 1 })
  expect(conversationByKey(next, 'c:p', 1)).toBe(after[0])
  expect(conversationByKey(next, 'chat:b', 1)?.chatIds).toEqual(['b'])
  expect(after[1]).toBe(first[0])
  expect(first[1]).toMatchObject({ chatIds: ['a', 'b'], unread: 0, mentions: 0 })
  expect(allConversations(state, 1)).toEqual(first)
  expect(chatList(next.chats).all).toEqual(Object.values(next.chats))
})

it('regroups on new chats, changes of person and status chats, keeping ties stable', () => {
  const a = chat('a', { contact_id: 'p', muted_until: 50 })
  const b = chat('b', { contact_id: 'p' })
  const c = chat('c', { kind: 'status' })
  let state = { ...emptyData, chats: indexById([a, b, c]) }
  expect(statusChatIds(state.chats)).toEqual(['c'])
  expect(allConversations(state, 1)).toHaveLength(1)
  for (const changes of [
    [{ ...b, contact_id: 'q' }],
    [chat('d'), { ...a, contact_id: 'q' }],
    [chat('c', { kind: 'group' }), chat('b', { kind: 'status' })],
    [chat('d', { pinned: true }), chat('c', { kind: 'group', snoozed_until: 10 })],
    [chat('d')],
  ]) {
    state = applyEvent(state, { type: 'chats.updated', seq: 1, data: { chats: changes } })
    for (const now of [1, 50, 5]) {
      const expected = buildConversations(Object.values(state.chats), {}, now)
      const list = allConversations(state, now)
      expect(list).toEqual(expected)
      for (const c of list) expect(conversationByKey(state, c.key, now)).toBe(c)
    }
  }
  expect(statusChatIds(state.chats)).toEqual(['b'])
  expect(conversationByKey(state, 'chat:b', 1)).toBeNull()
  expect(conversationByKey(state, 'c:p', 1)).toBeNull()
})
