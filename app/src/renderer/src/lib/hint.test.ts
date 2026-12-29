import { describe, expect, it } from 'vitest'
import { splitHint } from './hint'

describe('splitHint', () => {
  it('takes the first sentence', () => {
    expect(splitHint('One line. And more. And more.')).toEqual(['One line.', 'And more. And more.'])
  })
  it('leaves one sentence whole', () => {
    expect(splitHint('One line.')).toEqual(['One line.', ''])
    expect(splitHint('')).toEqual(['', ''])
  })
  it('does not stop at an abbreviation', () => {
    expect(splitHint('Eine App, z. B. Claude Code, liest mit. Du wählst.')).toEqual([
      'Eine App, z. B. Claude Code, liest mit.',
      'Du wählst.',
    ])
  })
  it('stops after a quote and before a French one', () => {
    expect(splitHint('Say “Atrium.” Then talk.')[0]).toBe('Say “Atrium.”')
    expect(splitHint('Lis en privé. « Comme mes chats » suit.')[1]).toBe(
      '« Comme mes chats » suit.',
    )
  })
})
