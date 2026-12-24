import { describe, expect, it } from 'vitest'
import { cardOf, isPhone, phonesOf } from './phone'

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
