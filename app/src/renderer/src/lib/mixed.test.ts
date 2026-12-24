import { describe, expect, it } from 'vitest'
import type { Conversation } from './merge'
import { mailOfRow, mailRowKey, mixRows } from './mixed'

const chat = (key: string, lastActivityAt: number, pinned = false): Conversation =>
  ({ key, lastActivityAt, pinned }) as Conversation
const mail = (id: string, date: number, returned_at?: number) => ({ id, date, returned_at })
const keys = (...args: Parameters<typeof mixRows>): string[] => mixRows(...args).map((r) => r.key)

describe('mail between the chats', () => {
  const chats = [chat('pin', 1, true), chat('a', 30), chat('b', 10)]

  it('sorts by date, with pinned chats on top', () => {
    expect(keys(chats, [mail('x', 40), mail('y', 20), mail('z', 5)], false)).toEqual([
      'pin',
      'mail:x',
      'a',
      'mail:y',
      'b',
      'mail:z',
    ])
  })

  it('puts snoozed mail where it came back', () => {
    expect(keys([chat('a', 30)], [mail('x', 1, 50)], false)).toEqual(['mail:x', 'a'])
  })

  it('ends at the last mail while there is more, but keeps pinned chats', () => {
    expect(keys(chats, [mail('x', 40), mail('y', 20)], true)).toEqual([
      'pin',
      'mail:x',
      'a',
      'mail:y',
    ])
  })

  it('is just the one kind without the other', () => {
    expect(keys([chat('a', 2), chat('b', 1)], [], false)).toEqual(['a', 'b'])
    expect(keys([], [mail('x', 1)], false)).toEqual(['mail:x'])
  })

  it('tells mail and chats apart by their key', () => {
    expect(mailOfRow(mailRowKey('web:1:a'))).toBe('web:1:a')
    expect(mailOfRow('chat:1')).toBeNull()
    expect(mailOfRow(null)).toBeNull()
  })
})
