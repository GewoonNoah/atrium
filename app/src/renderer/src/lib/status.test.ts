import { describe, expect, it } from 'vitest'
import { chat, message } from '@/testing/fixtures'
import { unreadBadgeTotal } from './chats'
import { buildConversations } from './merge'
import { groupStatuses, newerSeen, STATUS_TTL_MS, statusChatIds, statusNetworks } from './status'

const NOW = 10 * STATUS_TTL_MS
const update = (id: string, who: string, ago: number, patch = {}) =>
  message(id, {
    sender: { id: who, name: who, is_me: false },
    timestamp: NOW - ago,
    ...patch,
  })

describe('statusChatIds', () => {
  it('finds the chats with statuses, and looks again only when the chats changed', () => {
    const chats = { a: chat('a'), b: chat('b', { kind: 'status' }) }
    const ids = statusChatIds(chats)
    expect(ids).toEqual(['b'])
    expect(statusChatIds(chats)).toBe(ids)
    expect(statusChatIds({ ...chats, c: chat('c', { kind: 'status' }) })).toEqual(['b', 'c'])
    expect(statusChatIds({ a: chats.a })).toEqual([])
  })
})

describe('groupStatuses', () => {
  it('groups per person, oldest first, without what is older than a day', () => {
    const [sanne, ...rest] = groupStatuses(
      [update('2', 'sanne', 100), update('1', 'sanne', 200), update('0', 'sanne', STATUS_TTL_MS)],
      {},
      NOW,
    )
    expect(rest).toEqual([])
    expect(sanne?.items.map((m) => m.id)).toEqual(['1', '2'])
    expect(sanne).toMatchObject({ name: 'sanne', latestAt: NOW - 100, firstNew: 0 })
  })

  it('puts your own first, then new ones, then what you have seen', () => {
    const groups = groupStatuses(
      [
        update('a', 'seen', 10),
        update('b', 'new', 500),
        update('c', 'half', 400),
        update('d', 'half', 300),
        update('e', 'x', 900, { sender: { id: 'x', name: 'Alex', is_me: true } }),
      ],
      { seen: NOW - 10, half: NOW - 400 },
      NOW,
    )
    expect(groups.map((g) => [g.id, g.firstNew])).toEqual([
      ['me:whatsapp', -1],
      ['half', 1],
      ['new', 0],
      ['seen', -1],
    ])
  })

  it('leaves out deleted and empty ones', () => {
    const items = [
      update('1', 'a', 1, { deleted: true }),
      update('2', 'a', 1, { text: '' }),
      update('3', 'a', 1, { kind: 'system' }),
    ]
    expect(groupStatuses(items, {}, NOW)).toEqual([])
  })
})

describe('statusNetworks', () => {
  it('counts the people with something new, and keeps a network where all is seen', () => {
    const groups = groupStatuses(
      [
        update('a', 'noor', 10),
        update('b', 'noor', 20),
        update('c', 'kai', 30),
        update('d', 'sanne', 40, { network: 'instagram' }),
      ],
      { sanne: NOW },
      NOW,
    )
    expect(statusNetworks(groups)).toEqual([
      { id: 'instagram', fresh: 0 },
      { id: 'whatsapp', fresh: 2 },
    ])
    expect(statusNetworks([])).toEqual([])
  })
})

describe('newerSeen', () => {
  it('only goes forward', () => {
    expect(newerSeen({ a: 5, b: 5 }, { a: 4, b: 6, c: 1 })).toEqual({ b: 6, c: 1 })
  })
})

describe('a status chat', () => {
  const status = chat('s', { kind: 'status', unread_count: 7 })
  it('is no conversation and does not count as unread', () => {
    expect(buildConversations([status, chat('c')], {}, NOW).map((c) => c.key)).toEqual(['chat:c'])
    expect(unreadBadgeTotal([status], {}, NOW)).toBe(0)
  })
})
