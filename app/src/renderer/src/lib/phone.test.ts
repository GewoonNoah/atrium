import { describe, expect, it } from 'vitest'
import type { Contact, Identity } from '@/api/types'
import { cardOf, cardsText, isPhone, phonesOf, shareable } from './phone'

describe('isPhone', () => {
  it('takes numbers with a country code only', () => {
    expect(isPhone('+31 6 5550 0142')).toBe(true)
    expect(isPhone('+31655500142')).toBe(true)
    expect(isPhone('100012345678901')).toBe(false)
    expect(isPhone('@irisvos')).toBe(false)
    expect(isPhone('+31')).toBe(false)
    expect(isPhone(undefined)).toBe(false)
  })
})

describe('phonesOf', () => {
  it('gives a number once, however it is written', () => {
    expect(
      phonesOf([{ handle: '+31 6 5550 0142' }, { handle: '+31655500142' }, { handle: '@sanne' }]),
    ).toEqual(['+31 6 5550 0142'])
  })
})

describe('cardOf', () => {
  it('has the name from the network of the number', () => {
    expect(
      cardOf([
        { name: 'sanne.v', handle: 'sanne.v' },
        { name: 'Sanne Verhoef', handle: '+31655500142' },
      ]),
    ).toEqual({ name: 'Sanne Verhoef', phones: [{ number: '+31655500142' }] })
  })
  it('uses the number of someone without a name', () => {
    expect(cardOf([{ name: '+31 6 5550 0142', handle: '+31655500142' }])?.name).toBe('+31655500142')
  })
  it('is nothing without a number', () => {
    expect(cardOf([{ name: 'Iris', handle: '@irisvos' }])).toBeNull()
  })
})

describe('shareable', () => {
  const contact = (id: string, name: string, handles: string[]): Contact => ({
    id,
    display_name: name,
    identities: handles.map((handle) => ({ name: 'Sanne Verhoef', handle }) as Identity),
  })

  it('lists who has a number once, by the name you gave, and shares the name of the network', () => {
    const list = shareable(
      [contact('1', 'Sis', ['+31 6 5550 0142', '@sanne']), contact('2', 'Iris', ['@irisvos'])],
      [
        { id: 'a', name: 'Sanne V', handle: '+31655500142' },
        { id: 'b', name: 'Nina Roos', handle: '+31655500188' },
        { id: 'c', name: 'Me', handle: '+31655500100', is_me: true },
        { id: 'd', name: 'Ravi', handle: '@ravi' },
      ],
    )
    expect(list.map((s) => s.name)).toEqual(['Nina Roos', 'Sis'])
    expect(list[1]?.card).toEqual({
      name: 'Sanne Verhoef',
      phones: [{ number: '+31 6 5550 0142' }],
    })
  })
})

describe('cardsText', () => {
  it('has each name with its numbers, and a number without a name once', () => {
    expect(
      cardsText([
        { name: 'Nina', org: 'Club', phones: [{ number: '+31 1' }], emails: ['n@example.com'] },
        { name: '+31 2', phones: [{ number: '+31 2' }] },
      ]),
    ).toBe('Nina\nClub\n+31 1\nn@example.com\n\n+31 2')
  })
})
