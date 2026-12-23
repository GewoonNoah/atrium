import { expect, it } from 'vitest'
import { keepSame } from './same'

it('keeps the old list only when nothing in it changed', () => {
  const a = { n: 1 }
  const b = { n: 2 }
  const old = [a, b]
  expect(keepSame(old, [a, b])).toBe(old)
  for (const next of [[b, a], [a], [a, b, a], [a, { n: 2 }]]) expect(keepSame(old, next)).toBe(next)
  const first = [a]
  expect(keepSame(undefined, first)).toBe(first)
})
