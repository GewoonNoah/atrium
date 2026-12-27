import { describe, expect, it } from 'vitest'
import { favouritesIn, takesReaction } from './prefs'

describe('reactions that a chat takes', () => {
  it('takes everything without a list', () => {
    expect(takesReaction(undefined, '🦄')).toBe(true)
    expect(takesReaction([], '🦄')).toBe(true)
  })

  it('does not mind the invisible end of an emoji', () => {
    expect(takesReaction(['❤'], '❤️')).toBe(true)
    expect(takesReaction(['👍'], '👎')).toBe(false)
  })

  it('offers only what the chat takes', () => {
    expect(favouritesIn(['👍', '🦄'], ['👍', '🔥'])).toEqual(['👍'])
    expect(favouritesIn(['🦄', '🐙'], ['👍', '🔥', '🎉'])).toEqual(['👍', '🔥'])
    expect(favouritesIn(['🦄'], undefined)).toEqual(['🦄'])
  })
})
