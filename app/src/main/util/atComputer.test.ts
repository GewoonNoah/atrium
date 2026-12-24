import { describe, expect, it } from 'vitest'
import { AWAY_AFTER_S, watchComputer } from './atComputer'

describe('watchComputer', () => {
  const power = {
    idle: 0,
    locked: false,
    getSystemIdleTime: () => power.idle,
    getSystemIdleState: (after: number) =>
      power.locked ? ('locked' as const) : power.idle >= after ? 'idle' : 'active',
  }

  it('follows the computer, whatever window is in front', () => {
    const here = watchComputer(power)
    power.idle = 5
    expect(here(false)).toBe(true)
    power.idle = AWAY_AFTER_S
    expect(here(true)).toBe(false)
    power.idle = 0
    expect(here(false)).toBe(true)
    power.locked = true
    expect(here(true)).toBe(false)
  })

  it('only believes a window in front on a desktop that never tells', () => {
    power.idle = 0
    power.locked = false
    const here = watchComputer(power)
    expect(here(false)).toBe(false)
    expect(here(true)).toBe(true)
    expect(here(false)).toBe(false)
  })
})
