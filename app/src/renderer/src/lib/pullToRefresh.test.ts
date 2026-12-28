import { describe, expect, it, vi } from 'vitest'
import { createTouchPull, createWheelPull, PULL_AT } from './pullToRefresh'

const wheel = (timeStamp: number, deltaY: number, more = {}) => ({
  timeStamp,
  deltaY,
  deltaX: 0,
  deltaMode: 0,
  ctrlKey: false,
  ...more,
})

describe('createWheelPull', () => {
  it('counts scrolling up at the top, once for each movement', () => {
    const pull = createWheelPull()
    expect(pull(wheel(0, -100), true)).toBe(true)
    expect(pull(wheel(100, -100), true)).toBe(false)
    expect(pull(wheel(1000, -100), true)).toBe(true)
  })

  it('adds up the small steps of a trackpad', () => {
    const pull = createWheelPull()
    expect(pull(wheel(0, -30), true)).toBe(false)
    expect(pull(wheel(16, -30), true)).toBe(false)
    expect(pull(wheel(32, -30), true)).toBe(true)
  })

  it('does not count a movement that began further down', () => {
    const pull = createWheelPull()
    expect(pull(wheel(0, -100), false)).toBe(false)
    expect(pull(wheel(100, -100), true)).toBe(false)
    expect(pull(wheel(200, -100), true)).toBe(false)
  })

  it('leaves scrolling down, sideways and zooming alone', () => {
    expect(createWheelPull()(wheel(0, 100), true)).toBe(false)
    expect(createWheelPull()(wheel(0, -100, { deltaX: -200 }), true)).toBe(false)
    expect(createWheelPull()(wheel(0, -100, { ctrlKey: true }), true)).toBe(false)
  })

  it('understands a wheel that counts in lines', () => {
    expect(createWheelPull()(wheel(0, -3, { deltaMode: 1 }), true)).toBe(true)
  })
})

describe('createTouchPull', () => {
  const start = (atTop = true) => {
    const on = { move: vi.fn(), done: vi.fn() }
    const pull = createTouchPull(on)
    pull.down(100, 100, atTop)
    return { on, pull }
  }

  it('is done when let go far enough', () => {
    const { on, pull } = start()
    expect(pull.move(100, 300)).toBe(true)
    expect(on.move).toHaveBeenLastCalledWith(expect.any(Number), true)
    pull.up()
    expect(on.move).toHaveBeenLastCalledWith(0, false)
    expect(on.done).toHaveBeenCalledOnce()
  })

  it('does nothing after a short pull, or one that went back or was cancelled', () => {
    for (const end of ['short', 'back', 'cancel']) {
      const { on, pull } = start()
      pull.move(100, end === 'short' ? 100 + PULL_AT : 300)
      if (end === 'back') pull.move(100, 110)
      if (end === 'cancel') pull.cancel()
      pull.up()
      expect(on.done).not.toHaveBeenCalled()
      expect(on.move).toHaveBeenLastCalledWith(0, false)
    }
  })

  it('leaves scrolling and swiping a row alone', () => {
    for (const [x, y, atTop] of [
      [100, 50, true],
      [200, 110, true],
      [100, 300, false],
    ] as const) {
      const { on, pull } = start(atTop)
      expect(pull.move(x, y)).toBe(false)
      expect(pull.move(100, 400)).toBe(false)
      pull.up()
      expect(on.move).not.toHaveBeenCalled()
      expect(on.done).not.toHaveBeenCalled()
    }
  })
})
