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

const pageWith = (activeElement: unknown, meta: unknown = null) =>
  Object.assign(new EventTarget(), {
    documentElement: root,
    activeElement,
    querySelector: () => meta,
  })
const screenOf = (innerHeight: number) =>
  Object.assign(new EventTarget(), {
    visualViewport: view,
    innerWidth: 393,
    innerHeight,
    screen: { width: 393, height: 852 },
    scrollTo: vi.fn(),
    matchMedia: () => ({ matches: true }),
  })

describe('followKeyboard', () => {
  let stop: () => void
  let page: { innerWidth: number; innerHeight: number }
  let writing: boolean
  const scrollIntoView = vi.fn()
  beforeEach(() => {
    writing = true
    scrollIntoView.mockClear()
    vi.stubGlobal('navigator', { userAgent: 'Safari' })
    vi.stubGlobal('document', pageWith({ matches: () => writing, scrollIntoView }))
    page = Object.assign(screenOf(800), { innerWidth: 400 })
    vi.stubGlobal('window', page)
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

  it('brings the field in sight once for each height of the keyboard', () => {
    show(450)
    show(450)
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    show(400) // its row with suggestions
    expect(scrollIntoView).toHaveBeenCalledTimes(2)
    show(800)
    expect(scrollIntoView).toHaveBeenCalledTimes(2)
    show(450)
    expect(scrollIntoView).toHaveBeenCalledTimes(3)
  })

  it('puts everything back when the keyboard closes', () => {
    show(450)
    show(800)
    expect(values.get('--app-height')).toBeUndefined()
    expect(values.get('--safe-bottom')).toBeUndefined()
    expect(root.dataset.keyboard).toBeUndefined()
  })

  it('remembers how high the keyboard was, for the panel in its place', () => {
    show(450)
    show(800)
    expect(values.get('--keyboard-height')).toBe('350px')
    expect(values.get('--under-keyboard')).toBeUndefined()
  })

  it('tells how much of the page is under the keyboard', () => {
    show(450)
    expect(values.get('--under-keyboard')).toBe('350px')
    page.innerHeight = 450 // the browser made the page smaller: nothing is under it
    show(450)
    expect(values.get('--under-keyboard')).toBe('0px')
  })

  it('sees the keyboard when the page itself gets smaller, as on the home screen of an iPhone', () => {
    page.innerHeight = 450
    show(450)
    expect(values.get('--safe-bottom')).toBe('0px')
    expect(root.dataset.keyboard).toBe('')
    page.innerHeight = 800
    show(800)
    expect(root.dataset.keyboard).toBeUndefined()
  })

  it('does not take a smaller page for a keyboard when you are not writing', () => {
    writing = false
    page.innerHeight = 450
    show(450)
    expect(root.dataset.keyboard).toBeUndefined()
  })

  it('does not take turning the phone for a keyboard', () => {
    Object.assign(page, { innerWidth: 800, innerHeight: 400 })
    show(400)
    expect(root.dataset.keyboard).toBeUndefined()
  })

  it('does not take zooming in for a keyboard', () => {
    show(400, 2)
    expect(root.dataset.keyboard).toBeUndefined()
  })
})

describe('followKeyboard on the home screen of an iPhone', () => {
  const field = { matches: () => true, scrollIntoView: () => undefined }
  const meta = { content: 'viewport-fit=cover, interactive-widget=resizes-content' }
  let stop: () => void
  let win: ReturnType<typeof screenOf>
  let doc: ReturnType<typeof pageWith>
  const stored = new Map<string, string>()
  // The page itself gets smaller too.
  const shrink = (height: number): void => {
    win.innerHeight = height
    show(height)
  }
  beforeEach(() => {
    vi.useFakeTimers()
    win = screenOf(852)
    doc = pageWith(null, meta)
    vi.stubGlobal('navigator', { userAgent: 'iPhone' })
    vi.stubGlobal('document', doc)
    vi.stubGlobal('window', win)
    stored.clear()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    })
    show(852)
    stop = followKeyboard()
  })
  afterEach(() => {
    stop()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('asks iOS to leave the height of the page alone', () => {
    expect(meta.content).toBe('viewport-fit=cover')
  })

  it('fills the screen when the page stays small after the keyboard closed', () => {
    doc.activeElement = field
    shrink(523)
    expect(values.get('--app-height')).toBe('523px')
    doc.activeElement = null // and iOS says nothing
    vi.advanceTimersByTime(400)
    expect(values.get('--app-height')).toBe('852px')
    expect(values.get('--safe-bottom')).toBeUndefined()
    expect(root.dataset.keyboard).toBeUndefined()
    shrink(852)
    expect(values.get('--app-height')).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps the field above the bar of iOS when iOS leaves that bar out', () => {
    doc.activeElement = field
    show(456)
    vi.advanceTimersByTime(400)
    show(852)
    show(523)
    expect(values.get('--app-height')).toBe('456px')
    expect(values.get('--keyboard-height')).toBe('396px')
    expect(values.get('--under-keyboard')).toBe('396px')
    // Also after the app was closed.
    stop()
    show(852)
    stop = followKeyboard()
    show(523)
    expect(values.get('--app-height')).toBe('456px')
  })

  it('does not remember a height that the keyboard only passed', () => {
    doc.activeElement = field
    show(456)
    show(523)
    vi.advanceTimersByTime(400)
    expect(values.get('--app-height')).toBe('523px')
  })

  it('leaves a keyboard without the row with suggestions as it is', () => {
    doc.activeElement = field
    show(456)
    vi.advanceTimersByTime(400)
    show(504)
    expect(values.get('--app-height')).toBe('504px')
  })

  it('forgets a keyboard that was not seen for a week', () => {
    doc.activeElement = field
    show(456)
    vi.advanceTimersByTime(400)
    show(852)
    vi.advanceTimersByTime(8 * 24 * 60 * 60 * 1000)
    show(523)
    vi.advanceTimersByTime(400)
    expect(values.get('--app-height')).toBe('523px')
  })

  it('does not take the old height along when the phone turns', () => {
    win.innerWidth = 852
    show(852)
    shrink(393)
    expect(values.get('--app-height')).toBeUndefined()
  })
})
