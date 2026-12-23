import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { followKeyboard } from './viewport'

const values = new Map<string, string>()
const root = {
  dataset: {} as Record<string, string | undefined>,
  style: {
    setProperty: (name: string, value: string) => void values.set(name, value),
    removeProperty: (name: string) => void values.delete(name),
  },
}
const view = Object.assign(new EventTarget(), { height: 800, scale: 1 })
const show = (height: number, scale = 1): void => {
  Object.assign(view, { height, scale })
  view.dispatchEvent(new Event('resize'))
}

describe('followKeyboard', () => {
  let stop: () => void
  beforeEach(() => {
    vi.stubGlobal('document', { documentElement: root })
    vi.stubGlobal('window', { visualViewport: view, innerHeight: 800, scrollTo: vi.fn() })
    show(800)
    stop = followKeyboard()
  })
  afterEach(() => {
    stop()
    vi.unstubAllGlobals()
  })

  it('leaves no room for the home bar while the keyboard is open', () => {
    show(450)
    expect(values.get('--app-height')).toBe('450px')
    expect(values.get('--safe-bottom')).toBe('0px')
    expect(root.dataset.keyboard).toBe('')
  })

  it('puts everything back when the keyboard closes', () => {
    show(450)
    show(800)
    expect(values.get('--app-height')).toBeUndefined()
    expect(values.get('--safe-bottom')).toBeUndefined()
    expect(root.dataset.keyboard).toBeUndefined()
  })

  it('does not take zooming in for a keyboard', () => {
    show(400, 2)
    expect(root.dataset.keyboard).toBeUndefined()
  })
})
