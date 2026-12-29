import { describe, expect, it } from 'vitest'
import { createSpeed, glide, pagesOn, stretch } from './glide'

describe('createSpeed', () => {
  it('is the speed of the last bit, not of the whole way', () => {
    const speed = createSpeed()
    speed.start(0, 0)
    speed.add(1000, 10)
    speed.add(1050, 60)
    speed.add(1100, 110)
    expect(speed.now(1100)).toBeCloseTo(1)
  })

  it('is gone when the finger held still, and has a direction', () => {
    const speed = createSpeed()
    speed.start(0, 100)
    expect(speed.now(0)).toBe(0)
    speed.add(20, 80)
    expect(speed.now(25)).toBeCloseTo(-1)
    expect(speed.now(200)).toBe(0)
  })
})

describe('stretch', () => {
  it('follows less and less, and never past the room', () => {
    expect(stretch(-5, 100)).toBe(0)
    const [a, b, c] = [stretch(50, 100), stretch(100, 100), stretch(150, 100)] as const
    expect(b - a).toBeLessThan(a)
    expect(c - b).toBeLessThan(b - a)
    expect(stretch(1e6, 100)).toBeLessThan(100)
  })
})

describe('glide', () => {
  it('takes less time after a fast finger, within limits', () => {
    expect(glide(200, 5).ms).toBe(180)
    expect(glide(200, 0.1).ms).toBe(340)
    expect(glide(200, 2.5).ms).toBe(240)
    expect(glide(-200, -2.5)).toEqual(glide(200, 2.5))
  })

  it('has a curve that CSS takes, also without a way to go', () => {
    for (const g of [glide(0), glide(0, 3), glide(10, -4), glide(1, 50), glide(300)])
      expect(g.easing).toMatch(/^cubic-bezier\(0\.2, [01]\.\d\d, 0\.2, 1\)$/)
  })
})

describe('pagesOn', () => {
  it('goes to the nearest page, or on with a flick', () => {
    expect(pagesOn(-40, 100, 0, 1)).toBe(0)
    expect(pagesOn(-60, 100, 0, 1)).toBe(1)
    expect(pagesOn(60, 100, 0, 1)).toBe(-1)
    expect(pagesOn(-20, 100, -1, 1)).toBe(1)
    expect(pagesOn(20, 100, 1, 1)).toBe(-1)
  })

  it('goes back with a flick back, and never further than there are pages', () => {
    expect(pagesOn(-80, 100, 1, 1)).toBe(0)
    expect(pagesOn(80, 100, -1, 1)).toBe(0)
    expect(pagesOn(-290, 100, -1, 2)).toBe(2)
    expect(pagesOn(-50, 0, -1, 1)).toBe(0)
  })
})
