import { describe, expect, it } from 'vitest'
import type { Message } from '@/api/types'
import { chat, message } from '@/testing/fixtures'
import { notificationText, reactionLine, reactionText } from './notification'

const from = (name: string, patch: Partial<Message> = {}): Message =>
  message('m1', { sender: { id: 'u1', name, is_me: false }, text: 'On my way', ...patch })

describe('notificationText', () => {
  const group = chat('g', { kind: 'group', title: 'Weekend' })

  it('says who wrote in a group', () => {
    expect(notificationText(from('Sanne'), group, true)).toBe('Sanne: On my way')
    const poll = from('Sanne', { text: '', poll: { question: 'When?' } as Message['poll'] })
    expect(notificationText(poll, group, true)).toBe('Sanne: Poll: When?')
  })

  it('keeps the text out when previews are off, but still says who', () => {
    expect(notificationText(from('Sanne'), group, false)).toBe('Sanne: New message')
  })

  it('does not repeat a name that is the title already', () => {
    const dm = chat('d', { kind: 'dm', title: 'Sanne' })
    expect(notificationText(from('Sanne de Vries'), dm, true)).toBe('On my way')
    const channel = chat('n', { kind: 'channel', title: 'News' })
    expect(notificationText(from('News'), channel, true)).toBe('On my way')
  })

  it('leaves out a name that is not known', () => {
    expect(notificationText(from(''), group, true)).toBe('On my way')
  })
})

describe('reactionText', () => {
  const reaction = {
    message: from('Me', { text: 'See you\nat eight' }),
    name: 'Sanne',
    key: '❤️',
    timestamp: 1,
  }
  const dm = chat('d', { kind: 'dm', title: 'Sanne' })
  const group = chat('g', { kind: 'group', title: 'Weekend' })

  it('says what was reacted to, and by whom in a group', () => {
    expect(reactionText(reaction, dm, true)).toBe('❤️ Reacted to “See you at eight”')
    expect(reactionText(reaction, group, true)).toBe('Sanne: ❤️ Reacted to “See you at eight”')
  })

  it('keeps the text and the emoji out when previews are off', () => {
    expect(reactionText(reaction, group, false)).toBe('Sanne: Reacted to your message')
  })

  it('leaves out an emoji that only the network has', () => {
    expect(reactionText({ ...reaction, key: ':party:' }, dm, true)).toBe(
      'Reacted to “See you at eight”',
    )
  })
})

describe('reactionLine', () => {
  const reaction = {
    sender_name: 'Sanne Verhoef',
    is_me: false,
    key: '👍',
    text: 'See you\nat eight',
    timestamp: 1,
  }

  it('says who reacted to what', () => {
    expect(reactionLine(reaction, 'dm')).toBe('👍 Reacted to “See you at eight”')
    expect(reactionLine(reaction, 'group')).toBe('Sanne: 👍 Reacted to “See you at eight”')
    expect(reactionLine({ ...reaction, is_me: true }, 'group')).toBe(
      '👍 You reacted to “See you at eight”',
    )
  })

  it('does without a text or an emoji it can show', () => {
    expect(reactionLine({ ...reaction, key: ':party:', text: '' }, 'dm')).toBe(
      'Reacted to a message',
    )
  })
})
