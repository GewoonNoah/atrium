import { describe, expect, it } from 'vitest'
import { initials } from './colors'

describe('initials', () => {
  it.each([
    ['Sanne Verhoef', 'SV'],
    ['Jan van der Berg', 'JB'],
    ['mum', 'M'],
    ['Heerlijk 🎄', 'H'],
    ['🎄 Kerst 🎁', 'K'],
    ['Heeren (oud) 👨‍👩‍👧', 'HO'],
    ['#general', 'G'],
    ['élise', 'É'],
    ['Team 7', 'T7'],
    ['Noor Visser | Halden Group', 'NV'],
    ['Noor Visser via LinkedIn', 'NV'],
    ['Halden | Support', 'HS'],
    ['𝒜nna', '𝒜'],
  ])('%s gives %s', (name, want) => expect(initials(name)).toBe(want))

  it('shows a whole emoji, never half of one', () => {
    expect(initials('👨‍👩‍👧 ❤️')).toBe('👨‍👩‍👧')
    expect(initials('🇳🇱')).toBe('🇳🇱')
  })

  it.each(['', '+31 6 1234 5678', '...', '()'])('has nothing for %j', (name) =>
    expect(initials(name)).toBeNull(),
  )
})
