import { describe, expect, it } from 'vitest'
import { label } from '@/testing/fixtures'
import { emptyChatRule, hasThen, hasWhen, thenLines, whenLines } from './chatRules'

describe('rules for chats', () => {
  it('knows when one is not finished', () => {
    const rule = emptyChatRule()
    expect(hasWhen(rule.when)).toBe(false)
    expect(hasThen(rule)).toBe(false)
    expect(hasWhen({ has_files: false })).toBe(true)
    expect(hasWhen({ text: [] })).toBe(false)
    expect(hasThen({ then: {}, stop: true })).toBe(true)
  })

  it('says in words what one does', () => {
    expect(whenLines({ text: ['a', 'b', 'c'], kinds: ['group'], has_files: true })).toEqual([
      'The text has “a”, “b” or “c”',
      'Groups',
      'It has files',
    ])
    expect(
      thenLines({ label: 'l1', archive: true, notify: 'never' }, { l1: label('l1') }, true),
    ).toEqual(['Label Label l1', 'Archive', 'No notification', 'Leave out the rules after it'])
    expect(thenLines({ label: 'gone' })).toEqual(['A label that is gone'])
  })
})
