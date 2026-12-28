import { describe, expect, it } from 'vitest'
import { mailKeyOf, showMailKey } from './mailKeys'

describe('mailKeyOf', () => {
  it.each([
    ['j', 'next'],
    ['arrowup', 'previous'],
    ['o', 'open'],
    ['e', 'archive'],
    ['#', 'trash'],
    ['delete', 'trash'],
    ['backspace', 'trash'],
    ['a', 'replyAll'],
    ['u', 'unread'],
    ['mod+n', 'compose'],
    ['/', 'search'],
    ['h', 'snooze'],
    ['i', 'about'],
    ['q', null],
  ])('%s is %s', (combo, action) => expect(mailKeyOf(combo, {})).toBe(action))

  it('goes to a place with g and then its letter', () => {
    expect(mailKeyOf('i', {}, { combo: 'g', ago: 200 })).toBe('inbox')
    expect(mailKeyOf('t', {}, { combo: 'g', ago: 200 })).toBe('today')
    expect(mailKeyOf('i', {}, { combo: 'g', ago: 5000 })).toBe('about')
    expect(showMailKey('outbox', {})).toBe('G O')
  })
  it('does nothing else right after g', () =>
    expect(mailKeyOf('e', {}, { combo: 'g', ago: 200 })).toBeNull())
  it('follows the keys that someone chose for chats', () => {
    expect(mailKeyOf('n', { next: 'n' })).toBe('next')
    expect(mailKeyOf('j', { next: 'n' })).toBeNull()
    expect(showMailKey('next', { next: 'n' })).toBe('N')
  })
})
