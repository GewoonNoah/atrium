import { beforeEach, describe, expect, it } from 'vitest'
import { amendPile, dropPile, pilePhoto, pileText, pileUp } from './piles'

describe('the messages in the notification of a chat', () => {
  beforeEach(() => void dropPile('c'))

  it('has the newest at the bottom and counts them all', () => {
    expect([1, 2, 3, 4, 5].map((n) => pileUp('c', { id: `m${n}`, text: `text ${n}` }))).toEqual([
      1, 2, 3, 4, 5,
    ])
    expect(pileText('c')).toBe('text 2\ntext 3\ntext 4\ntext 5')
    expect(pileText('c', '❤️')).toBe('text 3\ntext 4\ntext 5\n❤️')
    expect(pileText('other', '❤️')).toBe('❤️')
  })

  it('says who wrote once for messages in a row', () => {
    const say = (id: string, writer: string, name: string, text: string): number =>
      pileUp('c', { id, text, writer: { id: writer, name, isChat: name === 'Family' } })
    say('m1', 'n', 'Naomi', 'one')
    say('m2', 'a', 'Arjan', 'two')
    say('m3', 'a', 'Arjan', 'three')
    expect(pileText('c')).toBe('Naomi: one\nArjan: two\nthree')
    // Without the one in between, and with somebody else who has the same name.
    amendPile('c', 'm3', null)
    say('m4', 'a2', 'Arjan', 'four')
    expect(pileText('c')).toBe('Naomi: one\nArjan: two\nArjan: four')
    // The group itself needs no name at the top, but below somebody else it does.
    dropPile('c')
    say('m5', 'g', 'Family', 'five')
    expect(pileText('c')).toBe('five')
    say('m6', 'n', 'Naomi', 'six')
    say('m7', 'g', 'Family', 'seven')
    expect(pileText('c')).toBe('five\nNaomi: six\nFamily: seven')
  })

  it('starts again after the chat was read', () => {
    pileUp('c', { id: 'm1', text: 'one' })
    dropPile('c')
    expect(pileUp('c', { id: 'm2', text: 'two' })).toBe(1)
    expect(pileText('c')).toBe('two')
  })

  it('follows a message that was edited or taken back', () => {
    pileUp('c', { id: 'm1', text: 'one' })
    pileUp('c', { id: 'm2', text: 'two' })
    amendPile('c', 'm1', 'uno')
    amendPile('c', 'm2', null)
    expect(pileText('c')).toBe('uno')
    expect(pileUp('c', { id: 'm3', text: 'three' })).toBe(2)
  })

  it('keeps the newest photo until it is taken back', () => {
    pileUp('c', { id: 'm1', text: 'one', photo: '/a' })
    pileUp('c', { id: 'm2', text: 'two', photo: '/b' })
    pileUp('c', { id: 'm3', text: 'do you see it?' })
    expect(pilePhoto('c')).toBe('/b')
    amendPile('c', 'm2', null)
    expect(pilePhoto('c')).toBe('/a')
    dropPile('c')
    expect(pilePhoto('c')).toBeUndefined()
  })

  it('leaves the room to the newest message', () => {
    pileUp('c', { id: 'm1', text: 'a'.repeat(200) })
    pileUp('c', { id: 'm2', text: 'b'.repeat(200) })
    expect(pileText('c')).toBe(`${'a'.repeat(40)}…\n${'b'.repeat(200)}`)
  })
})
