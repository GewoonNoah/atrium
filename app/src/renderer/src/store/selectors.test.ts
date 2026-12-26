import { expect, it } from 'vitest'
import { chat, contact } from '@/testing/fixtures'
import { allConversations } from './selectors'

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
