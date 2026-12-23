import { describe, expect, it } from 'vitest'
import { groupKey } from './forms'

describe('groupKey', () => {
  it('groups what is pasted, whatever is between the groups', () => {
    expect(groupKey('abcd-efgh\nJK', 12)).toEqual({ text: 'ABCD EFGH JK', caret: 12 })
  })
  it('keeps the caret at the same character', () => {
    // An X typed after the B of "ABCD EFGH".
    expect(groupKey('ABXCD EFGH', 3)).toEqual({ text: 'ABXC DEFG H', caret: 3 })
    // The fifth character starts a new group.
    expect(groupKey('ABCDE', 5)).toEqual({ text: 'ABCD E', caret: 6 })
  })
  it('goes back over the space when that is removed', () => {
    expect(groupKey('ABCDEFGH', 4)).toEqual({ text: 'ABCD EFGH', caret: 4 })
  })
  it('is empty for nothing', () => {
    expect(groupKey(' - ', 3)).toEqual({ text: '', caret: 0 })
  })
})
