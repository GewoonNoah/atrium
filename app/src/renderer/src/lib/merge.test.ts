import { describe, expect, it } from 'vitest'
import type { Account, Chat, Contact } from '@/api/types'
import { chat, contact, label } from '@/testing/fixtures'
import { accountMark, otherWays, viaName } from './accounts'
import {
  buildConversations,
  conversationKey,
  defaultChatId,
  filterConversations,
  photoOf,
  type InboxFilter,
  type InboxTab,
} from './merge'

const NOW = 1_000_000_000
const contacts = { p1: contact('p1', 'Sanne de Vries'), p2: contact('p2', 'Joost') }

const filterFor = (tab: InboxTab, patch: Partial<InboxFilter> = {}): InboxFilter => ({
  tab,
  network: null,
  label: null,
  labels: {},
  drafts: {},
  now: NOW,
  ...patch,
})

const keysOf = (chats: Chat[], filter: InboxFilter): string[] =>
  filterConversations(buildConversations(chats, contacts, NOW), filter).map((c) => c.key)

describe('buildConversations', () => {
  const wa = chat('wa', {
    contact_id: 'p1',
    last_activity_at: 100,
    unread_count: 2,
    title: '+31 6',
  })
  const tg = chat('tg', {
    contact_id: 'p1',
    network: 'telegram',
    last_activity_at: 300,
    unread_count: 1,
    mentions: 1,
    last_message: { sender_name: 'Sanne', is_me: false, text: 'hi', timestamp: 300 },
  })

  it('merges direct chats of one contact into one conversation', () => {
    const [c, ...rest] = buildConversations([wa, tg], contacts, NOW)
    expect(rest).toEqual([])
    expect(c).toMatchObject({
      key: 'c:p1',
      title: 'Sanne de Vries',
      contactId: 'p1',
      chatIds: ['tg', 'wa'],
      networks: ['telegram', 'whatsapp'],
      unread: 3,
      mentions: 1,
      lastActivityAt: 300,
    })
    expect(c?.lastMessage?.text).toBe('hi')
  })

  it('never merges groups, even with a contact id', () => {
    const group = chat('g', { kind: 'group', contact_id: 'p1' })
    const list = buildConversations([group, wa], contacts, NOW)
    expect(list.map((c) => c.key).sort()).toEqual(['c:p1', 'chat:g'])
    expect(conversationKey(group)).toBe('chat:g')
  })

  it('keeps a DM without a contact on its own', () => {
    expect(buildConversations([chat('x')], contacts, NOW)[0]?.key).toBe('chat:x')
  })

  it('survives a contact id that is not known', () => {
    const [c] = buildConversations([chat('x', { contact_id: 'gone', title: 'Old name' })], {}, NOW)
    expect(c).toMatchObject({ key: 'c:gone', title: 'Old name' })
  })

  it('sorts pinned first, then by recent activity', () => {
    const list = buildConversations(
      [
        chat('a', { last_activity_at: 500 }),
        chat('b', { last_activity_at: 100, pinned: true }),
        chat('c', { last_activity_at: 900 }),
      ],
      {},
      NOW,
    )
    expect(list.map((c) => c.key)).toEqual(['chat:b', 'chat:c', 'chat:a'])
  })

  it('is pinned when any member is, archived and request only when all are', () => {
    const [c] = buildConversations(
      [
        chat('a', { contact_id: 'p1', pinned: true, archived: true, request: true }),
        chat('b', { contact_id: 'p1', archived: false, request: true }),
      ],
      contacts,
      NOW,
    )
    expect(c).toMatchObject({ pinned: true, archived: false, request: true })
  })

  it('is muted only when every live chat is muted; archived members do not count', () => {
    const [c] = buildConversations(
      [
        chat('a', { contact_id: 'p1', muted_until: -1 }),
        chat('b', { contact_id: 'p1', archived: true }),
      ],
      contacts,
      NOW,
    )
    expect(c?.muted).toBe(true)
    const [d] = buildConversations(
      [chat('a', { contact_id: 'p1', muted_until: -1 }), chat('b', { contact_id: 'p1' })],
      contacts,
      NOW,
    )
    expect(d?.muted).toBe(false)
  })

  it('snoozedUntil is the earliest wake time, and only when every live chat is snoozed', () => {
    const snoozed = (id: string, until: number): Chat =>
      chat(id, { contact_id: 'p1', snoozed_until: until })
    const [both] = buildConversations(
      [snoozed('a', NOW + 500), snoozed('b', NOW + 100)],
      contacts,
      NOW,
    )
    expect(both?.snoozedUntil).toBe(NOW + 100)
    const [half] = buildConversations(
      [snoozed('a', NOW + 500), chat('b', { contact_id: 'p1' })],
      contacts,
      NOW,
    )
    expect(half?.snoozedUntil).toBeNull()
    const [over] = buildConversations([snoozed('a', NOW - 5)], contacts, NOW)
    expect(over?.snoozedUntil).toBeNull()
  })

  it('unions labels without duplicates', () => {
    const [c] = buildConversations(
      [
        chat('a', { contact_id: 'p1', labels: ['x', 'y'] }),
        chat('b', { contact_id: 'p1', labels: ['y', 'z'] }),
      ],
      contacts,
      NOW,
    )
    expect(c?.labels).toEqual(['x', 'y', 'z'])
  })

  it('takes the preview from the newest chat that has one', () => {
    const [c] = buildConversations(
      [
        chat('a', {
          contact_id: 'p1',
          last_activity_at: 10,
          last_message: { sender_name: 'A', is_me: true, text: 'old', timestamp: 10 },
        }),
        chat('b', { contact_id: 'p1', last_activity_at: 20 }),
      ],
      contacts,
      NOW,
    )
    expect(c?.lastMessage?.text).toBe('old')
  })

  it('has the newest reaction of a person, unless a message came after it', () => {
    const reaction = { sender_name: 'A', is_me: false, key: '👍', text: 'old', timestamp: 15 }
    const last = (at: number) =>
      buildConversations(
        [
          chat('a', { contact_id: 'p1', last_activity_at: 10, last_reaction: reaction }),
          chat('b', {
            contact_id: 'p1',
            last_activity_at: at,
            last_message: { sender_name: 'A', is_me: false, text: 'new', timestamp: at },
          }),
        ],
        contacts,
        NOW,
      )[0]?.lastReaction
    expect(last(12)).toEqual(reaction)
    expect(last(20)).toBeUndefined()
  })

  it('handles an empty list and a big one', () => {
    expect(buildConversations([], {}, NOW)).toEqual([])
    const many = Array.from({ length: 2000 }, (_, i) => chat(`c${i}`, { last_activity_at: i }))
    const list = buildConversations(many, {}, NOW)
    expect(list).toHaveLength(2000)
    expect(list[0]?.key).toBe('chat:c1999')
  })
})

describe('filterConversations', () => {
  const chats: Chat[] = [
    chat('dm-unread', {
      unread_count: 2,
      last_message: { sender_name: 'S', is_me: false, text: 'hi', timestamp: 1 },
    }),
    chat('dm-answered', {
      last_message: { sender_name: 'Me', is_me: true, text: 'ok', timestamp: 1 },
    }),
    chat('group', { kind: 'group', unread_count: 1 }),
    chat('channel', { kind: 'channel' }),
    chat('archived', { archived: true, unread_count: 5 }),
    chat('low', { low_priority: true, unread_count: 1 }),
    chat('request', { request: true, unread_count: 1 }),
    chat('later', { snoozed_until: NOW + 1000 }),
    chat('muted', { muted_until: -1, unread_count: 1 }),
  ]
  const run = (tab: InboxTab, patch: Partial<InboxFilter> = {}): string[] =>
    keysOf(chats, filterFor(tab, patch))
      .map((k) => k.replace('chat:', ''))
      .sort()

  it('all: everything except archived, low priority, requests and snoozed', () => {
    expect(run('all')).toEqual(['dm-answered', 'dm-unread', 'group', 'muted'])
  })

  it('channels: in their own list, and with the rest only for who wants that', () => {
    expect(run('channels')).toEqual(['channel'])
    expect(run('channels', { network: 'telegram' })).toEqual([])
    expect(run('all', { network: 'whatsapp' })).not.toContain('channel')
    expect(run('all', { channelsInInbox: true })).toContain('channel')
  })

  it('unread: only chats with unread messages, muted ones included', () => {
    expect(run('unread')).toEqual(['dm-unread', 'group', 'muted'])
  })

  it('people and groups split by kind', () => {
    expect(run('people')).toEqual(['dm-answered', 'dm-unread', 'muted'])
    expect(run('groups')).toEqual(['group'])
  })

  it('unanswered: direct chats whose last message is not mine', () => {
    expect(run('unanswered')).toEqual(['dm-unread'])
  })

  it('later: snoozed only', () => {
    expect(run('later')).toEqual(['later'])
  })

  it('low: low priority only (not archived)', () => {
    expect(run('low')).toEqual(['low'])
  })

  it('requests: strangers only', () => {
    expect(run('requests')).toEqual(['request'])
  })

  it('archived: archived only', () => {
    expect(run('archived')).toEqual(['archived'])
  })

  it('drafts: conversations with a draft, archived ones included', () => {
    const drafts = { 'chat:archived': { text: 'x', at: 1 }, 'chat:group': { text: 'y', at: 2 } }
    expect(run('drafts', { drafts })).toEqual(['archived', 'group'])
  })

  it('a snooze that has passed brings the chat back', () => {
    expect(keysOf([chat('x', { snoozed_until: NOW - 1 })], filterFor('all'))).toEqual(['chat:x'])
  })

  it('filters by network', () => {
    const mixed = [chat('a'), chat('b', { network: 'telegram' })]
    expect(keysOf(mixed, filterFor('all', { network: 'telegram' }))).toEqual(['chat:b'])
  })

  it('a merged conversation matches any of its networks', () => {
    const merged = [
      chat('a', { contact_id: 'p1' }),
      chat('b', { contact_id: 'p1', network: 'telegram' }),
    ]
    expect(keysOf(merged, filterFor('all', { network: 'whatsapp' }))).toEqual(['c:p1'])
    expect(keysOf(merged, filterFor('all', { network: 'telegram' }))).toEqual(['c:p1'])
    expect(keysOf(merged, filterFor('all', { network: 'slack' }))).toEqual([])
  })

  describe('labels', () => {
    const labels = {
      hidden: label('hidden', { hide_from_inbox: true }),
      quiet: label('quiet', { snoozed_until: NOW + 1 }),
      open: label('open'),
    }
    const labelled = [
      chat('in-hidden', { labels: ['hidden'], unread_count: 1 }),
      chat('in-quiet', { labels: ['quiet'] }),
      chat('in-open', { labels: ['open'] }),
      chat('none'),
    ]

    it('hides chats of a hidden or quiet label from the inbox', () => {
      expect(keysOf(labelled, filterFor('all', { labels }))).toEqual(['chat:in-open', 'chat:none'])
    })

    it('shows them under their own label', () => {
      expect(keysOf(labelled, filterFor('all', { labels, label: 'hidden' }))).toEqual([
        'chat:in-hidden',
      ])
      expect(keysOf(labelled, filterFor('all', { labels, label: 'quiet' }))).toEqual([
        'chat:in-quiet',
      ])
    })

    it('the unread tab under a label still needs unread messages', () => {
      expect(keysOf(labelled, filterFor('unread', { labels, label: 'hidden' }))).toEqual([
        'chat:in-hidden',
      ])
      expect(keysOf(labelled, filterFor('unread', { labels, label: 'open' }))).toEqual([])
    })

    it('ignores a label that no longer exists', () => {
      const ghost = [chat('g', { labels: ['gone'] })]
      expect(keysOf(ghost, filterFor('all', { labels }))).toEqual(['chat:g'])
    })
  })

  it('a conversation never appears in two exclusive tabs', () => {
    const tabs: InboxTab[] = ['all', 'channels', 'later', 'low', 'requests', 'archived']
    const conversations = buildConversations(chats, {}, NOW)
    for (const c of conversations) {
      const hits = tabs.filter((tab) => filterConversations([c], filterFor(tab)).length > 0)
      expect(hits.length).toBeLessThanOrEqual(1)
    }
  })
})

describe('defaultChatId', () => {
  const [c] = buildConversations(
    [
      chat('a', { contact_id: 'p1', last_activity_at: 1 }),
      chat('b', { contact_id: 'p1', last_activity_at: 2 }),
    ],
    contacts,
    NOW,
  )

  it('prefers the network of the last incoming message', () => {
    expect(defaultChatId(c!, 'a')).toBe('a')
  })

  it('falls back to the most recent chat when that chat is not part of it', () => {
    expect(defaultChatId(c!, 'zzz')).toBe('b')
    expect(defaultChatId(c!)).toBe('b')
  })
})

describe('reuse of built conversations', () => {
  const a = chat('a', { contact_id: 'p1', last_activity_at: 200 })
  const b = chat('b', { contact_id: 'p2', last_activity_at: 100 })
  const find = (list: ReturnType<typeof buildConversations>, key: string) =>
    list.find((c) => c.key === key)

  it('keeps the object of a chat that did not change', () => {
    const before = buildConversations([a, b], contacts, NOW)
    const after = buildConversations([{ ...a, unread_count: 5 }, b], contacts, NOW + 1)
    expect(find(after, 'c:p2')).toBe(find(before, 'c:p2'))
    expect(find(after, 'c:p1')).not.toBe(find(before, 'c:p1'))
    expect(find(after, 'c:p1')?.unread).toBe(5)
  })

  it('builds again when the contact changed or a chat joined it', () => {
    buildConversations([a, b], contacts, NOW)
    const renamed = { ...contacts, p1: contact('p1', 'Sanne Jansen') }
    expect(find(buildConversations([a, b], renamed, NOW), 'c:p1')?.title).toBe('Sanne Jansen')
    const extra = chat('a2', { contact_id: 'p1', network: 'telegram', last_activity_at: 50 })
    expect(find(buildConversations([a, extra], contacts, NOW), 'c:p1')?.chatIds).toEqual([
      'a',
      'a2',
    ])
    expect(find(buildConversations([a], contacts, NOW), 'c:p1')?.chatIds).toEqual(['a'])
  })

  it('notices that a mute or a snooze ended, and works when the clock goes back', () => {
    const quiet = chat('q', { muted_until: NOW + 10, snoozed_until: NOW + 20 })
    const at = (now: number) => buildConversations([quiet], {}, now)[0]
    expect(at(NOW)).toMatchObject({ muted: true, snoozedUntil: NOW + 20 })
    expect(at(NOW + 10)).toMatchObject({ muted: false, snoozedUntil: NOW + 20 })
    expect(at(NOW + 20)).toMatchObject({ muted: false, snoozedUntil: null })
    expect(at(NOW)).toMatchObject({ muted: true, snoozedUntil: NOW + 20 })
  })
})

describe('several accounts on one network', () => {
  const account = (id: string, network: Account['network'], created_at: number): Account => ({
    id,
    network,
    display_name: id,
    handle: '',
    state: 'connected',
    created_at,
  })
  // a2 was added after a1, both on WhatsApp; t1 is the only Telegram account.
  const accounts = {
    a2: account('a2', 'whatsapp', 200),
    a1: account('a1', 'whatsapp', 100),
    t1: account('t1', 'telegram', 300),
  }
  const work = chat('work', { contact_id: 'p1', account_id: 'a1', last_activity_at: 300 })
  const home = chat('home', { contact_id: 'p1', account_id: 'a2', last_activity_at: 200 })
  const tg = chat('tg', {
    contact_id: 'p1',
    account_id: 't1',
    network: 'telegram',
    last_activity_at: 100,
  })

  it('is one conversation with a person, whichever account they write to', () => {
    const list = buildConversations([work, home, tg], contacts, NOW)
    expect(list.map((c) => [c.key, c.chatIds])).toEqual([['c:p1', ['work', 'home', 'tg']]])
    expect(list[0]).toMatchObject({ title: 'Sanne de Vries', accountIds: ['a1', 'a2', 't1'] })
  })

  it('offers the accounts that have no chat with the person yet', () => {
    const p1 = {
      ...(contacts.p1 as Contact),
      identities: [{ network: 'whatsapp', remote_id: 'sanne', account_id: 'a1', name: 'Sanne' }],
    }
    expect(otherWays([work], p1, accounts)).toEqual([{ account: accounts.a2, personId: 'sanne' }])
    expect(otherWays([work, home], p1, accounts)).toEqual([])
    expect(otherWays([{ ...work, kind: 'group' }], p1, accounts)).toEqual([])
    const off = { ...accounts, a2: { ...accounts.a2, state: 'logged_out' as const } }
    expect(otherWays([work], p1, off)).toEqual([])
  })

  it('shows the photo of the picked account, and none when it has none there', () => {
    const wa = { ...work, avatar_url: '/wa' }
    const p1 = { ...contacts.p1, avatar_url: '/person' }
    const [c] = buildConversations([wa, tg], { p1 }, NOW)
    if (!c) throw new Error('no conversation')
    expect(photoOf(c, null, p1)).toBe('/person')
    expect(photoOf(c, 'work', p1)).toBe('/wa')
    expect(photoOf(c, 'tg', p1)).toBeUndefined()
  })

  it('gives each chat the key of the conversation it is in', () => {
    expect([work, home, tg].map((c) => conversationKey(c))).toEqual(['c:p1', 'c:p1', 'c:p1'])
  })

  it('filters on one account', () => {
    const list = buildConversations([work, tg], contacts, NOW)
    const keys = (account: string) =>
      filterConversations(list, filterFor('all', { network: 'whatsapp', account })).map(
        (c) => c.key,
      )
    expect(keys('a1')).toEqual(['c:p1'])
    expect(keys('a2')).toEqual([])
  })

  it('keeps a hidden account out of the list until its own inbox is open', () => {
    const list = buildConversations([work, home, tg], contacts, NOW)
    const keys = (patch: Partial<InboxFilter>) =>
      filterConversations(list, filterFor('all', patch)).map((c) => c.key)
    expect(keys({ hidden: ['a2'] })).toEqual(['c:p1'])
    expect(keys({ hidden: ['a2'], network: 'whatsapp', account: 'a2' })).toEqual(['c:p1'])
    // Merged with a chat on Telegram, which is not hidden.
    expect(keys({ hidden: ['a1', 'a2'] })).toEqual(['c:p1'])
    expect(keys({ hidden: ['a1', 'a2', 't1'] })).toEqual([])
  })

  it('names and colours each account where the network has several', () => {
    expect(viaName(accounts, 'a2', 'WhatsApp')).toBe('WhatsApp · a2')
    expect(viaName(accounts, 't1', 'Telegram')).toBe('Telegram')
    const first = accountMark(accounts, 'a1')
    const second = accountMark(accounts, 'a2')
    expect(first?.label).toBe('a1')
    expect(second?.color).not.toBe(first?.color)
    expect(accountMark(accounts, 't1')).toBeNull()
  })
})
