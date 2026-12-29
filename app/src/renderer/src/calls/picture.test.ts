import { expect, it } from 'vitest'
import { fit, Pace } from './picture'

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

it('sends less when the line does not take it, and slowly more again', () => {
  const pace = new Pace(1000, 400)
  pace.slow(0)
  pace.slow(200) // the same hiccup
  expect(pace.rate).toBe(700)
  pace.slow(1500)
  pace.slow(3000)
  expect(pace.rate).toBe(400)
  pace.sent(4000)
  expect(pace.rate).toBe(400)
  pace.sent(8000)
  expect(pace.rate).toBe(480)
  // Asking for a whole picture is normal once, and means loss when it goes on.
  const other = new Pace(1000, 400)
  for (const t of [0, 100, 2000]) other.missed(t)
  expect(other.rate).toBe(1000)
  other.missed(4000)
  expect(other.rate).toBe(700)
})
