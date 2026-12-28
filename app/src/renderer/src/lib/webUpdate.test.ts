import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/store', () => ({ useStore: { getState: () => ({}), setState: vi.fn() } }))
vi.mock('./web', () => ({ isWebVersion: true }))
const busy = vi.hoisted(() => ({ now: false }))
vi.mock('./busy', () => ({ AWAY_MS: 300_000, busyNow: () => busy.now }))
const page = (id: string): string => `<head><meta name="atrium-build" content="${id} 1700"></head>`
vi.stubGlobal('document', { head: { innerHTML: page('aaa') } })
const { checkWebUpdate, ownBuild, readBuild, updateWhenAway, useWebUpdate } =
  await import('./webUpdate')

describe('updates of the browser version', () => {
  beforeEach(() => useWebUpdate.setState({ status: 'idle', next: null, quiet: false }))
  const answers = (html: string, status = 200) =>
    vi.stubGlobal('fetch', async () => new Response(html, { status }))

  it('reads which build a page is', () => {
    expect(ownBuild).toEqual({ id: 'aaa', at: 1700 })
    expect(readBuild('<head></head>')).toBeNull()
  })
  it('tells the newest from an older one', async () => {
    answers(page('aaa'))
    await checkWebUpdate()
    expect(useWebUpdate.getState()).toEqual({ status: 'current', next: null, quiet: false })
    answers(page('bbb'))
    await checkWebUpdate()
    expect(useWebUpdate.getState()).toEqual({
      status: 'ready',
      next: { id: 'bbb', at: 1700 },
      quiet: false,
    })
  })
  it('does not take an error page for a new version, and keeps what it found', async () => {
    answers('down', 503)
    await checkWebUpdate()
    expect(useWebUpdate.getState().status).toBe('error')
    const next = { id: 'bbb', at: 1 }
    useWebUpdate.setState({ status: 'ready', next })
    await checkWebUpdate()
    expect(useWebUpdate.getState()).toMatchObject({ status: 'ready', next })
  })
})

describe('starting again by itself', () => {
  const page = new EventTarget()
  const reload = vi.fn()
  let stop = (): void => undefined
  beforeEach(() => {
    vi.useFakeTimers()
    const kept = new Map<string, string>()
    vi.stubGlobal('window', page)
    vi.stubGlobal('document', new EventTarget())
    vi.stubGlobal('navigator', { onLine: true })
    vi.stubGlobal('location', { reload })
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    })
    reload.mockClear()
    busy.now = false
    useWebUpdate.setState({ status: 'ready', next: { id: 'bbb', at: 1 } })
    stop = updateWhenAway()
  })
  afterEach(() => {
    stop()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('waits until nobody touched the page for a while, and does it once', async () => {
    await vi.advanceTimersByTimeAsync(280_000)
    page.dispatchEvent(new Event('keydown'))
    await vi.advanceTimersByTimeAsync(280_000)
    expect(reload).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reload).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(900_000)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does not break off a call, and does nothing without a new version', async () => {
    busy.now = true
    await vi.advanceTimersByTimeAsync(900_000)
    busy.now = false
    useWebUpdate.setState({ status: 'current', next: null })
    await vi.advanceTimersByTimeAsync(900_000)
    expect(reload).not.toHaveBeenCalled()
  })
})
