import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { haptic, hapticOnRelease } from './haptics'
import { watchLongPress } from './longPress'

vi.mock('./haptics', () => ({ haptic: vi.fn(), hapticOnRelease: vi.fn() }))

/** Stands in for the document and for a chat in it: events reach both in one step. */
class Target extends EventTarget {
  closest = (): this => this
}

let page: Target
let menus: number
let clicks: number
let opens: boolean
let stop: () => void

const touch = (type: string, x = 10, y = 10, pointerType = 'touch'): void => {
  page.dispatchEvent(
    Object.assign(new Event(type), {
      clientX: x,
      clientY: y,
      pointerId: 1,
      isPrimary: true,
      pointerType,
    }),
  )
}
const click = (): void => {
  const event = new Event('click', { cancelable: true })
  page.dispatchEvent(event)
  if (!event.defaultPrevented) clicks += 1
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('MouseEvent', Event)
  page = new Target()
  menus = 0
  vi.mocked(haptic).mockReset()
  vi.mocked(hapticOnRelease).mockReset()
  clicks = 0
  opens = true
  page.addEventListener('contextmenu', (event) => {
    menus += 1
    if (opens) event.preventDefault()
  })
  stop = watchLongPress(page as unknown as Document)
})

afterEach(() => {
  stop()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('watchLongPress', () => {
  it('opens the menu, and letting go does not open the chat', () => {
    touch('pointerdown')
    vi.advanceTimersByTime(600)
    touch('pointerup')
    click()
    expect([menus, clicks]).toEqual([1, 0])
    touch('pointerdown')
    touch('pointerup')
    click()
    expect([menus, clicks]).toEqual([1, 1])
  })

  it('leaves scrolling, a tap and the mouse alone', () => {
    touch('pointerdown')
    touch('pointermove', 10, 40)
    vi.advanceTimersByTime(600)
    touch('pointerdown')
    touch('pointerup')
    vi.advanceTimersByTime(600)
    touch('pointerdown', 10, 10, 'mouse')
    vi.advanceTimersByTime(600)
    expect(menus).toBe(0)
  })

  it('does not open a second menu where the browser sent its own', () => {
    touch('pointerdown')
    page.dispatchEvent(new Event('contextmenu', { cancelable: true }))
    vi.advanceTimersByTime(600)
    expect(menus).toBe(1)
    expect(haptic).toHaveBeenCalledTimes(1)
  })

  it('does not tick for the right mouse button', () => {
    touch('pointerdown', 10, 10, 'mouse')
    page.dispatchEvent(new Event('contextmenu', { cancelable: true }))
    vi.advanceTimersByTime(600)
    expect(haptic).not.toHaveBeenCalled()
  })

  it('does not tick where nothing opens', () => {
    opens = false
    touch('pointerdown')
    vi.advanceTimersByTime(600)
    touch('pointerup')
    expect(haptic).not.toHaveBeenCalled()
    expect(hapticOnRelease).not.toHaveBeenCalled()
  })

  it('lets the click that ticks on an iPhone through, and still stops the one of letting go', () => {
    vi.mocked(haptic).mockImplementation(click)
    vi.mocked(hapticOnRelease).mockImplementation(click)
    touch('pointerdown')
    vi.advanceTimersByTime(600)
    expect(clicks).toBe(1)
    touch('pointerup')
    expect(clicks).toBe(2)
    click()
    expect(clicks).toBe(2)
  })
})
