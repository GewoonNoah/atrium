import { describe, expect, it } from 'vitest'
import { customEmoji, reactionName } from './customEmoji'

describe('emoji of a network itself', () => {
  it('has a picture and a name', () => {
    expect(customEmoji('emoji:ab12:party:parrot')).toEqual({
      url: '/v1/media/ab12',
      name: 'party:parrot',
    })
    expect(reactionName('emoji:ab12:wave')).toBe(':wave:')
  })

  it('leaves an ordinary emoji alone', () => {
    expect(customEmoji('👍')).toBeNull()
    expect(customEmoji(':wave:')).toBeNull()
    expect(reactionName('👍')).toBe('👍')
  })
})
