import { describe, expect, it } from 'vitest'
import type { Typed } from '@/api/types'
import { message } from '@/testing/fixtures'
import {
  movedOn,
  buildTimeline,
  findFirstUnreadId,
  type TimelineItem,
  type TimelineOptions,
} from './timeline'

const at = (d: number, h: number, m = 0): number => new Date(2026, 5, d, h, m).getTime()
const NOW = at(15, 12)

const options = (patch: Partial<TimelineOptions> = {}): TimelineOptions => ({
  now: NOW,
  separateNetworks: false,
  groupChatIds: new Set(),
  ...patch,
})

const shape = (items: TimelineItem[]): string[] =>
  items.map((i) => (i.type === 'message' ? `m:${i.message.id}` : i.type))

describe('buildTimeline: days', () => {
  it('starts with a day label and adds one per new day', () => {
    const items = buildTimeline(
      [
        message('1', { timestamp: at(13, 10) }),
        message('2', { timestamp: at(14, 10) }),
        message('3', { timestamp: at(14, 11) }),
        message('4', { timestamp: at(15, 9) }),
      ],
      options(),
    )
    expect(shape(items)).toEqual(['day', 'm:1', 'day', 'm:2', 'm:3', 'day', 'm:4'])
    expect(
      items.filter((i) => i.type === 'day').map((i) => (i as { label: string }).label),
    ).toEqual(['Saturday', 'Yesterday', 'Today'])
  })

  it('splits at local midnight, not after 24 hours', () => {
    const items = buildTimeline(
      [message('1', { timestamp: at(14, 23, 59) }), message('2', { timestamp: at(15, 0, 1) })],
      options(),
    )
    expect(shape(items)).toEqual(['day', 'm:1', 'day', 'm:2'])
  })

  it('returns nothing for no messages', () => {
    expect(buildTimeline([], options())).toEqual([])
  })
})

describe('buildTimeline: grouping', () => {
  const same = (id: string, ts: number, sender = 'u1'): ReturnType<typeof message> =>
    message(id, {
      timestamp: ts,
      sender: { id: sender, name: sender, is_me: sender === 'me' },
    })

  it('groups messages of one sender within five minutes', () => {
    const items = buildTimeline(
      [same('1', at(15, 10)), same('2', at(15, 10, 4)), same('3', at(15, 10, 8))],
      options(),
    ).filter((i) => i.type === 'message')
    const flags = items.map((i) => (i.type === 'message' ? [i.firstInGroup, i.lastInGroup] : []))
    // 10:00 -> 10:04 is under five minutes; 10:04 -> 10:08 is again, as the gap counts from the previous message.
    expect(flags).toEqual([
      [true, false],
      [false, false],
      [false, true],
    ])
  })

  it('shows the time under the last message of a group, and the next one a while after it', () => {
    const items = buildTimeline(
      [same('1', at(15, 10)), same('2', at(15, 10, 2)), same('3', at(15, 11))],
      options(),
    ).filter((i) => i.type === 'message')
    expect(items.map((i) => (i.type === 'message' ? i.timeBelow : null))).toEqual([
      false,
      true,
      true,
    ])
  })

  it('starts a new group after five minutes or another sender', () => {
    const items = buildTimeline(
      [same('1', at(15, 10)), same('2', at(15, 10, 5)), same('3', at(15, 10, 6), 'u2')],
      options(),
    ).filter((i) => i.type === 'message')
    expect(items.map((i) => i.type === 'message' && i.firstInGroup)).toEqual([true, true, true])
  })

  it('does not group my messages with the other side', () => {
    const items = buildTimeline(
      [same('1', at(15, 10), 'u1'), same('2', at(15, 10, 1), 'me')],
      options(),
    )
    expect(items.filter((i) => i.type === 'message' && i.firstInGroup)).toHaveLength(2)
  })

  it('shows the sender name only in group chats, on the first of a group, never for me', () => {
    const items = buildTimeline(
      [
        message('1', { timestamp: at(15, 10), chat_id: 'g' }),
        message('2', { timestamp: at(15, 10, 1), chat_id: 'g' }),
        message('3', {
          timestamp: at(15, 10, 2),
          chat_id: 'g',
          sender: { id: 'me', name: 'Me', is_me: true },
        }),
        message('4', { timestamp: at(15, 10, 3), chat_id: 'dm' }),
      ],
      options({ groupChatIds: new Set(['g']) }),
    ).filter((i) => i.type === 'message')
    expect(items.map((i) => i.type === 'message' && i.showSender)).toEqual([
      true,
      false,
      false,
      false,
    ])
  })

  it('uses the client transaction id as row id, so a sent message keeps its row', () => {
    const [, row] = buildTimeline([message('srv', { client_txn_id: 'txn-1' })], options())
    expect(row?.id).toBe('txn-1')
  })
})

describe('buildTimeline: dividers', () => {
  const list = [
    message('1', { timestamp: at(15, 9) }),
    message('2', { timestamp: at(15, 10) }),
    message('3', { timestamp: at(15, 11) }),
  ]

  it('puts the "new" divider before the first unread message and breaks the group', () => {
    const items = buildTimeline(list, options({ firstUnreadId: '2', unreadCount: 2 }))
    expect(shape(items)).toEqual(['day', 'm:1', 'unread', 'm:2', 'm:3'])
    expect(items.find((i) => i.type === 'unread')).toMatchObject({ count: 2 })
    const second = items.find((i) => i.type === 'message' && i.message.id === '2')
    expect(second).toMatchObject({ firstInGroup: true })
  })

  it('shows no divider without a count', () => {
    expect(
      shape(buildTimeline(list, options({ firstUnreadId: '2', unreadCount: 0 }))),
    ).not.toContain('unread')
    expect(shape(buildTimeline(list, options({ unreadCount: 3 })))).not.toContain('unread')
  })

  it('puts a network separator where the network changes, instead of a day label', () => {
    const items = buildTimeline(
      [
        message('1', { timestamp: at(15, 9), network: 'whatsapp' }),
        message('2', { timestamp: at(15, 9, 1), network: 'telegram' }),
        message('3', { timestamp: at(15, 9, 2), network: 'telegram' }),
        message('4', { timestamp: at(15, 9, 3), network: 'whatsapp' }),
      ],
      options({ separateNetworks: true }),
    )
    expect(shape(items)).toEqual(['network', 'm:1', 'network', 'm:2', 'm:3', 'network', 'm:4'])
    expect(items[0]).toMatchObject({ network: 'whatsapp', dayLabel: 'Today' })
  })

  it('separates two accounts of one network in a merged timeline', () => {
    const items = buildTimeline(
      [
        message('1', { timestamp: at(15, 9), account_id: 'a1' }),
        message('2', { timestamp: at(15, 9, 1), account_id: 'a2' }),
      ],
      options({ separateNetworks: true }),
    )
    expect(shape(items)).toEqual(['network', 'm:1', 'network', 'm:2'])
    expect(items[2]).toMatchObject({ network: 'whatsapp', accountId: 'a2' })
  })

  it('a system line is a notice and ends the group', () => {
    const items = buildTimeline(
      [
        message('1', { timestamp: at(15, 9) }),
        message('2', { timestamp: at(15, 9, 1), kind: 'system' }),
        message('3', { timestamp: at(15, 9, 2) }),
      ],
      options(),
    )
    expect(shape(items)).toEqual(['day', 'm:1', 'notice', 'm:3'])
    expect(items[3]).toMatchObject({ firstInGroup: true })
    expect(items[1]).toMatchObject({ lastInGroup: true })
  })
})

describe('buildTimeline: threads and deleted', () => {
  it('keeps replies in a thread out of the main timeline, but shows the root', () => {
    const items = buildTimeline(
      [
        message('root', { timestamp: at(15, 9), thread_root: 'root', thread_count: 2 }),
        message('r1', { timestamp: at(15, 9, 1), thread_root: 'root' }),
        message('r2', { timestamp: at(15, 9, 2), thread_root: 'root' }),
        message('plain', { timestamp: at(15, 9, 3) }),
      ],
      options(),
    )
    expect(shape(items)).toEqual(['day', 'm:root', 'm:plain'])
  })

  it('hides deleted messages only when asked', () => {
    const list = [
      message('1', { timestamp: at(15, 9), deleted: true }),
      message('2', { timestamp: at(15, 9, 1) }),
    ]
    expect(shape(buildTimeline(list, options()))).toEqual(['day', 'm:1', 'm:2'])
    expect(shape(buildTimeline(list, options({ hideDeleted: true })))).toEqual(['day', 'm:2'])
  })

  it('a hidden deleted message does not leave a day label behind', () => {
    const list = [
      message('1', { timestamp: at(14, 9), deleted: true }),
      message('2', { timestamp: at(15, 9) }),
    ]
    expect(shape(buildTimeline(list, options({ hideDeleted: true })))).toEqual(['day', 'm:2'])
  })

  it('handles two thousand messages', () => {
    const many = Array.from({ length: 2000 }, (_, i) =>
      message(`m${i}`, { timestamp: at(15, 0) + i * 1000 }),
    )
    expect(buildTimeline(many, options())).toHaveLength(2001)
  })
})

describe('findFirstUnreadId', () => {
  const list = [
    message('1', { timestamp: 1 }),
    message('2', { timestamp: 2 }),
    message('me', { timestamp: 3, sender: { id: 'me', name: 'Me', is_me: true } }),
    message('sys', { timestamp: 4, kind: 'system' }),
    message('3', { timestamp: 5 }),
  ]

  it('is the oldest of the last N incoming messages, skipping mine and system lines', () => {
    expect(findFirstUnreadId(list, 1)).toBe('3')
    expect(findFirstUnreadId(list, 2)).toBe('2')
    expect(findFirstUnreadId(list, 3)).toBe('1')
  })

  it('falls back to the first incoming message when the count is larger than the history', () => {
    expect(findFirstUnreadId(list, 50)).toBe('1')
  })

  it('is undefined for zero unread or no messages', () => {
    expect(findFirstUnreadId(list, 0)).toBeUndefined()
    expect(findFirstUnreadId([], 3)).toBeUndefined()
  })
})

describe('buildTimeline: messages of agents', () => {
  const list = [
    message('1', { timestamp: at(15, 9, 0) }),
    message('2', { timestamp: at(15, 9, 1), agent: true }),
    message('3', { timestamp: at(15, 9, 2), agent: true }),
    message('4', { timestamp: at(15, 9, 3) }),
    message('5', { timestamp: at(15, 9, 4), agent: true }),
  ]

  it('shows them as messages when they are not hidden, apart from what the person wrote', () => {
    const items = buildTimeline(list, options())
    expect(shape(items)).toEqual(['day', 'm:1', 'm:2', 'm:3', 'm:4', 'm:5'])
    const first = items.map((i) => (i.type === 'message' ? i.firstInGroup : null))
    expect(first).toEqual([null, true, true, false, true, true])
  })

  it('folds each run into one line', () => {
    const items = buildTimeline(list, options({ hideAgents: true }))
    expect(shape(items)).toEqual(['day', 'm:1', 'agents', 'm:4', 'agents'])
    expect(items[2]).toMatchObject({ messages: [{ id: '2' }, { id: '3' }] })
  })

  it('shows the ones that were opened', () => {
    const items = buildTimeline(
      list,
      options({ hideAgents: true, openAgents: new Set(['2', '3']) }),
    )
    expect(shape(items)).toEqual(['day', 'm:1', 'm:2', 'm:3', 'm:4', 'agents'])
  })

  it('does not fold over a new day', () => {
    const items = buildTimeline(
      [
        message('1', { timestamp: at(14, 9), agent: true }),
        message('2', { timestamp: at(15, 9), agent: true }),
      ],
      options({ hideAgents: true }),
    )
    expect(shape(items)).toEqual(['day', 'agents', 'day', 'agents'])
  })
})

describe('movedOn', () => {
  it('lets go of a highlight once the reader moved after it was shown', () => {
    const placed = { id: 'm1', at: 1000 }
    expect(movedOn(null, 'm1', 2000)).toBe(false)
    expect(movedOn(placed, 'm1', 900)).toBe(false)
    expect(movedOn(placed, 'm1', 1200)).toBe(true)
    // Another message is a new jump.
    expect(movedOn(placed, 'm2', 1200)).toBe(false)
  })
})

describe('buildTimeline: typed and sent nothing', () => {
  const typed = (id: number, to: number, patch: Partial<Typed> = {}): Typed => ({
    id,
    chat_id: 'c1',
    name: 'Sanne',
    from: to - 5000,
    to,
    ...patch,
  })
  const messages = [
    message('1', { timestamp: at(14, 10) }),
    message('2', { timestamp: at(14, 10, 1) }),
    message('3', { timestamp: at(15, 9) }),
  ]
  const lines = (list: Typed[]): string[] =>
    buildTimeline(messages, options({ typed: list })).map((i) =>
      i.type === 'message'
        ? `m:${i.message.id}`
        : i.type === 'typed'
          ? `typed:${i.entries.map((e) => e.id).join()}`
          : i.id,
    )

  it('stands between the messages of that time, as one line', () => {
    expect(
      lines([
        typed(1, at(14, 9)), // older than the page that is loaded
        typed(2, at(14, 10) + 1000),
        typed(3, at(14, 10) + 2000, { name: 'Tom' }),
        typed(4, at(15, 9, 30)),
      ]),
    ).toEqual(['day:1', 'm:1', 'typed:2,3', 'm:2', 'day:3', 'm:3', 'typed:4'])
  })

  it('keeps a recording apart, because that line says something else', () => {
    expect(
      lines([
        typed(1, at(15, 9, 1)),
        typed(2, at(15, 9, 2), { voice: true }),
        typed(3, at(15, 9, 3)),
      ]),
    ).toEqual(['day:1', 'm:1', 'm:2', 'day:3', 'm:3', 'typed:1', 'typed:2', 'typed:3'])
  })

  it('gets a day of its own when nobody wrote that day', () => {
    expect(lines([typed(1, at(14, 23)), typed(2, at(15, 8)), typed(3, at(15, 10))])).toEqual([
      'day:1',
      'm:1',
      'm:2',
      'typed:1',
      'day:typed:2',
      'typed:2',
      'm:3',
      'typed:3',
    ])
  })

  it('ends the group of messages it interrupts', () => {
    const items = buildTimeline(messages, options({ typed: [typed(1, at(14, 10) + 1000)] }))
    const groups = items.flatMap((i) => (i.type === 'message' ? [i.firstInGroup] : []))
    expect(groups).toEqual([true, true, true])
  })

  it('puts nothing after old messages, because newer ones are still to come there', () => {
    const list = [typed(1, at(14, 10) + 1000), typed(2, at(15, 10))]
    const items = buildTimeline(messages, options({ typed: list, past: true }))
    expect(items.flatMap((i) => (i.type === 'typed' ? [i.id] : []))).toEqual(['typed:1'])
    expect(shape(items).at(-1)).toBe('m:3')
  })

  it('leaves the list of the caller as it was', () => {
    const list = [typed(1, at(15, 10))]
    lines(list)
    expect(list).toHaveLength(1)
  })
})
