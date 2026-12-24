import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REPEAT_MS, whileFocused, whileHere } from './viewing'

let focused = true
let win: EventTarget

const look = (on: boolean): void => {
  focused = on
  win.dispatchEvent(new Event(on ? 'focus' : 'blur'))
}

beforeEach(() => {
  vi.useFakeTimers()
  focused = true
  win = new EventTarget()
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', { hasFocus: () => focused })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('whileFocused', () => {
  it('says so at once, repeats it, and takes it back at the end', () => {
    const tell = vi.fn()
    const stop = whileFocused(tell)
    vi.advanceTimersByTime(REPEAT_MS)
    stop()
    vi.advanceTimersByTime(REPEAT_MS * 3)
    look(true)
    expect(tell.mock.calls).toEqual([[true], [true], [false]])
  })

  it('follows the focus of the window', () => {
    const tell = vi.fn()
    const stop = whileFocused(tell)
    look(false)
    vi.advanceTimersByTime(REPEAT_MS * 3)
    expect(tell.mock.calls).toEqual([[true], [false]])
    look(true)
    expect(tell).toHaveBeenLastCalledWith(true)
    stop()
  })

  it('stays silent in a window that never had focus', () => {
    focused = false
    const tell = vi.fn()
    whileFocused(tell)()
    expect(tell).not.toHaveBeenCalled()
  })
})

describe('whileHere', () => {
  let here: boolean | Error = true
  const look = async (): Promise<boolean> => {
    if (here instanceof Error) throw here
    return here
  }

  it('repeats that somebody is here, and says once that they left', async () => {
    here = true
    const tell = vi.fn()
    const stop = whileHere(look, tell)
    await vi.advanceTimersByTimeAsync(REPEAT_MS)
    here = false
    await vi.advanceTimersByTimeAsync(REPEAT_MS * 3)
    expect(tell.mock.calls).toEqual([[true], [true], [false]])
    here = true
    await vi.advanceTimersByTimeAsync(REPEAT_MS)
    stop()
    await vi.advanceTimersByTimeAsync(REPEAT_MS * 3)
    expect(tell.mock.calls.slice(3)).toEqual([[true], [false]])
  })

  it('counts as away when the computer does not answer', async () => {
    here = new Error('no answer')
    const tell = vi.fn()
    const stop = whileHere(look, tell)
    await vi.advanceTimersByTimeAsync(REPEAT_MS * 2)
    stop()
    expect(tell).not.toHaveBeenCalled()
  })
})
