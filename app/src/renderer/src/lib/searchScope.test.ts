import { describe, expect, it } from 'vitest'
import { absorb, placesOf, type Chip } from './searchScope'

const chip = (key: Chip['key'], value: string): Chip => ({ key, value })

describe('placesOf', () => {
  it('asks every place for plain words', () => {
    expect(placesOf([], ' offer noor ')).toEqual({
      chats: 'offer noor',
      mail: 'offer noor',
      events: { q: 'offer noor', from: undefined, to: undefined },
    })
  })

  it('leaves out the places that do not know a filter', () => {
    const from = placesOf([chip('from', 'Noor de Wit')], 'offer')
    expect(from.mail).toBe('from:"Noor de Wit" offer')
    expect(from.events).toBeNull()
    expect(placesOf([chip('has', 'file')], '').mail).toBe('has:file')
    expect(placesOf([chip('has', 'photo')], 'beach')).toEqual({
      chats: 'has:photo beach',
      mail: null,
      events: null,
    })
    expect(placesOf([chip('in', 'whatsapp')], 'offer')).toEqual({
      chats: 'in:whatsapp offer',
      mail: null,
      events: null,
    })
  })

  it('looks in one place with in:', () => {
    expect(placesOf([chip('in', 'mail')], 'offer')).toEqual({
      chats: null,
      mail: 'offer',
      events: null,
    })
    expect(placesOf([chip('in', 'calendar')], '')).toEqual({
      chats: null,
      mail: null,
      events: { q: '', from: undefined, to: undefined },
    })
  })

  it('counts a filter that has no space after it yet', () => {
    expect(placesOf([], 'offer in:mail')).toMatchObject({ chats: null, mail: 'offer' })
    expect(placesOf([], 'offer from:noor')).toMatchObject({
      chats: 'offer from:noor',
      mail: 'from:noor offer',
      events: null,
    })
  })

  it('gives days to the calendar as moments here', () => {
    const { events } = placesOf([chip('after', '2026-03-01'), chip('before', '2026-04-01')], 'team')
    expect(events).toEqual({
      q: 'team',
      from: new Date(2026, 2, 1).getTime(),
      to: new Date(2026, 3, 1).getTime(),
    })
  })
})

describe('absorb', () => {
  it('makes a chip of a finished filter only', () => {
    expect(absorb('offer from:noor', [])).toEqual({ text: 'offer from:noor', chips: [] })
    expect(absorb('from:noor offer', [])).toEqual({ text: 'offer', chips: [chip('from', 'noor')] })
  })
})
