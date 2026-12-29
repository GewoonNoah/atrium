import { expect, it } from 'vitest'
import { fit } from './picture'

it('makes a screen as small as the codec needs, in the same shape', () => {
  expect(fit(1280, 720)).toEqual({ width: 1280, height: 720 })
  expect(fit(801, 601)).toEqual({ width: 800, height: 600 })
  for (const [w, h] of [
    [1920, 1080],
    [3440, 1440],
    [1080, 1920],
    [1366, 768],
  ] as const) {
    const { width, height } = fit(w, h)
    expect(Math.ceil(width / 16) * Math.ceil(height / 16)).toBeLessThanOrEqual(3600)
    expect(width * height).toBeGreaterThan(800_000)
    expect([width % 2, height % 2]).toEqual([0, 0])
    expect(Math.abs(width / height - w / h)).toBeLessThan(0.01)
  }
})
