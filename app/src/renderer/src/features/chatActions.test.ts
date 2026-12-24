import { describe, expect, it, vi } from 'vitest'
import type { Chat, Message } from '@/api/types'

vi.stubGlobal('location', { search: '' })
const { canReplyPrivately, quoteText } = await import('./chatActions')

const from = (over: Partial<Message> = {}): Message =>
  ({
    id: 'm1',
    chat_id: 'g1',
    text: 'Who has the key?',
    kind: 'text',
    sender: { id: 'bob', name: 'Bob', is_me: false },
    attachments: [],
    reactions: [],
    ...over,
  }) as unknown as Message
const chat = (over: Partial<Chat>): Chat => ({ kind: 'group', ...over }) as Chat

describe('canReplyPrivately', () => {
  it('is for what someone else wrote among others', () => {
    expect(canReplyPrivately(from(), chat({}))).toBe(true)
    expect(canReplyPrivately(from(), chat({ read_only: true }))).toBe(true)
    expect(canReplyPrivately(from(), chat({ kind: 'channel' }))).toBe(true)
    expect(canReplyPrivately(from(), chat({ kind: 'channel', read_only: true }))).toBe(false)
    expect(canReplyPrivately(from(), chat({ kind: 'dm' }))).toBe(false)
    expect(canReplyPrivately(from(), undefined)).toBe(false)
    expect(canReplyPrivately(from({ deleted: true }), chat({}))).toBe(false)
    const mine = from({ sender: { id: 'me', name: 'You', is_me: true } })
    expect(canReplyPrivately(mine, chat({}))).toBe(false)
  })
})

describe('quoteText', () => {
  it('quotes every line, and says what a photo is', () => {
    expect(quoteText(from({ text: 'One\nTwo' }))).toBe('> One\n> Two\n\n')
    const photo = from({ text: '', attachments: [{ id: 'a', kind: 'image' }] as never })
    expect(quoteText(photo)).toBe('> Photo\n\n')
  })
  it('cuts a long text', () => {
    expect(quoteText(from({ text: 'x'.repeat(500) })).length).toBeLessThan(310)
  })
})
