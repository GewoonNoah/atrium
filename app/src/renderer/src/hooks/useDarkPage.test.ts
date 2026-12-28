import { expect, it } from 'vitest'
import { pageColor } from './useDarkPage'

it('gives the core a page color it can read', () => {
  expect(pageColor(' #1C2028')).toBe('1c2028')
  expect(pageColor('#000')).toBe('000000')
  expect(pageColor('color-mix(in srgb, red, blue)')).toBe('0f1115')
  expect(pageColor('')).toBe('0f1115')
})
