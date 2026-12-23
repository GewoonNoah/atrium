import { describe, expect, it } from 'vitest'
import type { Message } from '@/api/types'
import { chat, label, message } from '@/testing/fixtures'
import {
  codeToCopy,
  isMuted,
  isSnoozed,
  shouldNotify,
  unreadBadgeTotal,
  type NotifyContext,
} from './chats'

const NOW = 1_000_000_000

const base = (patch: Partial<NotifyContext> = {}, msg: Partial<Message> = {}): NotifyContext => ({
  isNew: true,
  message: message('m1', { timestamp: NOW - 1000, ...msg }),
  chat: chat('c1', { unread_count: 1 }),
  now: NOW,
  windowFocused: false,
  enabled: true,
  channels: false,
  labels: {},
  ...patch,
})

describe('isMuted and isSnoozed', () => {
  it('muted forever, until later, expired and never', () => {
    expect(isMuted(chat('a', { muted_until: -1 }), NOW)).toBe(true)
    expect(isMuted(chat('a', { muted_until: NOW + 1 }), NOW)).toBe(true)
    expect(isMuted(chat('a', { muted_until: NOW }), NOW)).toBe(false)
    expect(isMuted(chat('a', { muted_until: null }), NOW)).toBe(false)
    expect(isMuted(chat('a'), NOW)).toBe(false)
  })

  it('snoozed only while the wake time is ahead', () => {
    expect(isSnoozed(chat('a', { snoozed_until: NOW + 1 }), NOW)).toBe(true)
    expect(isSnoozed(chat('a', { snoozed_until: NOW }), NOW)).toBe(false)
    expect(isSnoozed(chat('a', { snoozed_until: null }), NOW)).toBe(false)
  })
})

describe('a word or a rule', () => {
  const quiet = chat('c1', { muted_until: -1, low_priority: true, archived: true })
  it('goes above how the chat is set', () => {
    const alert = { notify: 'always', word: 'storing' } as const
    expect(shouldNotify(base({ chat: quiet }, { alert }))).toBe(true)
    expect(shouldNotify(base({}, { alert: { notify: 'never' } }))).toBe(false)
  })

  it('stays quiet while notifications are off, for strangers and for old messages', () => {
    const alert = { notify: 'always' } as const
    expect(shouldNotify(base({ enabled: false }, { alert }))).toBe(false)
    expect(shouldNotify(base({ chat: chat('c1', { request: true }) }, { alert }))).toBe(false)
    expect(shouldNotify(base({}, { alert, timestamp: NOW - 2 * 60_000 - 1 }))).toBe(false)
  })
})

describe('shouldNotify', () => {
  it('notifies for a fresh incoming message in the background', () => {
    expect(shouldNotify(base())).toBe(true)
  })

  it.each<[string, Partial<NotifyContext>, Partial<Message>?]>([
    ['notifications are off', { enabled: false }],
    ['the window has focus', { windowFocused: true }],
    ['the message is not new', { isNew: false }],
    ['the chat is unknown', { chat: undefined }],
    ['it is my own message', {}, { sender: { id: 'me', name: 'Me', is_me: true } }],
    ['it was deleted', {}, { deleted: true }],
    ['it is a system line', {}, { kind: 'system' }],
    ['it is a notice', {}, { kind: 'notice' }],
    ['it is older than two minutes', {}, { timestamp: NOW - 2 * 60_000 - 1 }],
    ['the chat is a request', { chat: chat('c1', { request: true }) }],
    ['the chat is blocked', { chat: chat('c1', { blocked: true }) }],
    ['the chat is low priority', { chat: chat('c1', { low_priority: true }) }],
    ['the chat is archived', { chat: chat('c1', { archived: true }) }],
    ['the chat is muted', { chat: chat('c1', { muted_until: -1 }) }],
    ['the chat is a channel', { chat: chat('c1', { kind: 'channel' }) }],
    ['only mentions count and there is none', { chat: chat('c1', { mentions_only: true }) }],
  ])('stays quiet when %s', (_why, patch, msg) => {
    expect(shouldNotify(base(patch, msg))).toBe(false)
  })

  it('notifies in a mentions-only chat when there is a mention', () => {
    const c = chat('c1', { mentions_only: true, mentions: 1 })
    expect(shouldNotify(base({ chat: c }))).toBe(true)
  })

  it('accepts a message exactly two minutes old', () => {
    expect(shouldNotify(base({}, { timestamp: NOW - 2 * 60_000 }))).toBe(true)
  })

  it('stays quiet for a label outside its active hours or snoozed', () => {
    const labels = { l: label('l', { snoozed_until: NOW + 1000 }) }
    const c = chat('c1', { labels: ['l'] })
    expect(shouldNotify(base({ chat: c, labels }))).toBe(false)
    expect(shouldNotify(base({ chat: c, labels: {} }))).toBe(true)
  })
})

describe('unreadBadgeTotal', () => {
  it('counts unread of normal chats only', () => {
    const chats = [
      chat('a', { unread_count: 2 }),
      chat('b', { unread_count: 3, archived: true }),
      chat('c', { unread_count: 4, request: true }),
      chat('d', { unread_count: 5, low_priority: true }),
      chat('e', { unread_count: 6, muted_until: -1 }),
      chat('f', { unread_count: 7, labels: ['quiet'] }),
      chat('g', { unread_count: 1, labels: ['other', 'unknown'] }),
    ]
    const labels = {
      quiet: label('quiet', { snoozed_until: NOW + 1 }),
      other: label('other'),
    }
    expect(unreadBadgeTotal(chats, labels, NOW)).toBe(3)
  })

  it('counts a channel only for who has them among the chats', () => {
    const c = chat('a', { kind: 'channel', unread_count: 2 })
    expect(unreadBadgeTotal([c], {}, NOW)).toBe(0)
    expect(unreadBadgeTotal([c], {}, NOW, true)).toBe(2)
  })

  it('is zero for nothing', () => {
    expect(unreadBadgeTotal([], {}, NOW)).toBe(0)
  })

  it('counts a chat again once its mute has expired', () => {
    const c = chat('a', { unread_count: 2, muted_until: NOW - 1 })
    expect(unreadBadgeTotal([c], {}, NOW)).toBe(2)
  })
})

describe('codeToCopy', () => {
  const dm = chat('c1')
  const text = 'Your code is 123 456'
  const code = (msg: Partial<Message> = {}, to = dm): string | null =>
    codeToCopy(message('m1', { text, timestamp: NOW - 1000, ...msg }), to, NOW)

  it('gives the code of a new direct message', () => expect(code()).toBe('123456'))
  it('leaves other messages alone', () => {
    expect(code({ text: 'See you at eight' })).toBeNull()
    expect(code({ sender: { id: 'me', name: 'Me', is_me: true } })).toBeNull()
    expect(code({ timestamp: NOW - 10 * 60_000 })).toBeNull()
    expect(code({}, chat('g', { kind: 'group' }))).toBeNull()
    expect(code({}, chat('r', { request: true }))).toBeNull()
  })
})
