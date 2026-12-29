import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useLock } from './appLock'
import { dropNotice, useNotices } from './notices'

const page = Object.assign(new EventTarget(), {
  visibilityState: 'visible',
  focused: true,
  hasFocus: () => page.focused,
  documentElement: new EventTarget(),
})
const bridge = { inFront: vi.fn(async () => true), mouseHere: vi.fn(async () => false) }
vi.stubGlobal('window', Object.assign(new EventTarget(), { document: page, atrium: bridge }))
vi.stubGlobal('document', page)
vi.stubGlobal('BroadcastChannel', undefined)
const { atriumInUse, busyPlace, followFront, isBusy, showNotice, whenBusy } =
  await import('./front')

const NOW = 1_000_000
const look = {
  visible: true,
  focused: true,
  inside: true,
  typed: 0,
  moved: NOW - 1000,
  beside: false,
}

describe('isBusy', () => {
  it.each([
    ['the mouse is on the window in front', {}, true],
    ['nobody touched it for minutes', { moved: NOW - 3 * 60_000 }, false],
    ['the window is minimized', { visible: false }, false],
    ['the mouse went to another screen', { inside: false }, false],
    ['somebody types with the mouse elsewhere', { inside: false, typed: NOW - 5000 }, true],
    ['the mouse moves over it while another app has the keys', { focused: false }, true],
    ['the mouse only lies on it then', { focused: false, moved: NOW - 20_000 }, false],
    [
      'the mouse is on the page of a mailbox',
      { focused: false, inside: false, beside: true },
      true,
    ],
  ])('%s', (_, patch, busy) => {
    expect(isBusy({ ...look, ...patch }, NOW)).toBe(busy)
  })
})

describe('followFront', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    useLock.setState({ locked: false })
  })
  const move = (x: number) =>
    window.dispatchEvent(Object.assign(new Event('pointermove'), { screenX: x, screenY: 0 }))
  const leave = () =>
    page.documentElement.dispatchEvent(
      Object.assign(new Event('pointerleave'), { pointerType: 'mouse' }),
    )

  it('follows the mouse to another screen and back', async () => {
    followFront(true, () => 'c1')
    const back = vi.fn()
    whenBusy(back)
    move(1)
    expect(busyPlace()).toEqual({ id: null, open: ['c1'] })
    leave()
    await vi.advanceTimersByTimeAsync(31_000)
    expect(atriumInUse()).toBe(false)
    back.mockClear()
    move(2)
    expect(back).toHaveBeenCalledOnce()
    expect(atriumInUse()).toBe(true)

    // On the page of a mailbox, which only the app can see.
    bridge.mouseHere.mockResolvedValue(true)
    page.focused = false
    leave()
    window.dispatchEvent(new Event('blur'))
    await vi.advanceTimersByTimeAsync(31_000)
    expect(atriumInUse()).toBe(true)
    bridge.mouseHere.mockResolvedValue(false)
    await vi.advanceTimersByTimeAsync(3000)
    expect(atriumInUse()).toBe(false)
  })

  it('shows one notice for each message, and none behind the lock', () => {
    page.focused = true
    move(3)
    const notice = { title: 'Sanne', body: 'Hi', chatId: 'c1', tag: 'c1#m1' }
    showNotice({ id: null, open: [] }, notice)
    showNotice({ id: null, open: [] }, { ...notice, body: 'Hello?' })
    showNotice({ id: null, open: [] }, { ...notice, body: 'More', tag: 'c1#m2' })
    showNotice({ id: null, open: [] }, { ...notice, body: 'Other', tag: 'c10#m1' })
    expect(useNotices.getState().list.map((n) => n.body)).toEqual(['Other', 'More', 'Hello?'])
    dropNotice('c1')
    expect(useNotices.getState().list.map((n) => n.body)).toEqual(['Other'])
    useLock.setState({ locked: true })
    expect(useNotices.getState().list).toEqual([])
    expect(atriumInUse()).toBe(false)
  })
})
