import { expect, it } from 'vitest'
import { linesIn } from './textLines'

it.each([
  ['Dentist', 1],
  ['Team update', 2],
  ['Daily stand-up', 2],
  ['A b c d', 1],
  ['Hairdresser', 2],
  ['', 1],
])('counts the lines of %s', (text, lines) => {
  expect(linesIn(text, 9, (t) => t.length)).toBe(lines)
})
