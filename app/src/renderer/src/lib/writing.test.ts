import { beforeEach, describe, expect, it } from 'vitest'
import { findHotkey } from './hotkeys'
import { isText, isWritingIn, markWriting } from './writing'

beforeEach(() => markWriting(null))

describe('isWritingIn', () => {
  it('is only true in the chat where the user is busy', () => {
    expect(isWritingIn('a')).toBe(false)
    markWriting('a')
    expect(isWritingIn('a')).toBe(true)
  })

  it('ends when another chat opens, also after coming back', () => {
    markWriting('a')
    expect(isWritingIn('b')).toBe(false)
    expect(isWritingIn('a')).toBe(false)
  })

  it('ends when the chat closes', () => {
    markWriting('a')
    expect(isWritingIn(null)).toBe(false)
    expect(isWritingIn('a')).toBe(false)
  })
})

describe('isText', () => {
  const text = (key: string, onMessage: boolean): boolean =>
    isText(key, findHotkey(key.toLowerCase(), {}), onMessage)

  it.each(['e', 'E', 'h', 'm', 'é', '1'])('%s is text', (key) => {
    expect(text(key, false)).toBe(true)
  })

  it.each(['Enter', 'Delete', 'ArrowDown', ' ', '?', '/'])('%s is not', (key) => {
    expect(text(key, false)).toBe(false)
  })

  it('leaves the keys of a message alone, but never archives from there', () => {
    expect(text('c', true)).toBe(false)
    expect(text('r', true)).toBe(false)
    expect(text('1', true)).toBe(false)
    expect(text('e', true)).toBe(true)
  })
})
