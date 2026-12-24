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
  let page: { innerWidth: number; innerHeight: number }
  let writing: boolean
  beforeEach(() => {
    writing = true
    page = { innerWidth: 400, innerHeight: 800 }
    vi.stubGlobal('document', {
      documentElement: root,
      activeElement: { matches: () => writing },
    })
    vi.stubGlobal('window', Object.assign(page, { visualViewport: view, scrollTo: vi.fn() }))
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
