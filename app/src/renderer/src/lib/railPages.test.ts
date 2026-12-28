import { describe, expect, it } from 'vitest'
import { railPages } from './railPages'

describe('railPages', () => {
  it('has the usual pages when nobody chose, without the empty ones but always with mail', () => {
    expect(railPages([], new Set())).toEqual([
      'chats',
      'mail',
      'today',
      'calendar',
      'status',
      'channels',
    ])
    expect(railPages([], new Set(['mail', 'status', 'channels']))).toEqual([
      'chats',
      'mail',
      'today',
      'calendar',
    ])
  })

  it('keeps your own choice in its order, also when a page is empty', () => {
    expect(railPages(['calls', 'chats', 'status'], new Set(['status']))).toEqual([
      'calls',
      'chats',
      'status',
    ])
  })

  it('always has the chats, no doubles and nothing unknown', () => {
    expect(railPages(['mail', 'nope', 'mail', 'settings', 'files'], new Set())).toEqual([
      'chats',
      'mail',
      'files',
    ])
  })
})
