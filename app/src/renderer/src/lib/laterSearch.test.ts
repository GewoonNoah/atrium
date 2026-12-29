import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHttpClient } from '@/api/http'
import { laterSearch, latestSearch, typingDelay } from './laterSearch'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('latestSearch', () => {
  it('combines secondary requests until that place is explicitly selected', async () => {
    const run = vi.fn((q: string) => Promise.resolve(q))
    const { start } = latestSearch<string>(32, vi.fn(), vi.fn())
    start('co', run, true)
    await vi.advanceTimersByTimeAsync(20)
    start('coffee', run, true)
    await vi.advanceTimersByTimeAsync(30)
    expect(run).not.toHaveBeenCalled()
    start('coffee', run)
    expect(run).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(32)
    expect(run).toHaveBeenCalledOnce()
    start('tea', run, true)
    await vi.advanceTimersByTimeAsync(32)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('starts on input, keeps the request on render and cancels it when the key changes', async () => {
    const done = vi.fn()
    const clear = vi.fn()
    const run = vi.fn((key: string, _signal: AbortSignal) => Promise.resolve(key))
    const { start, stop } = latestSearch<string>(32, done, clear)
    start('coffee', run)
    expect(run).toHaveBeenCalledOnce()
    start('coffee', run)
    start('meeting', run)
    expect(run.mock.calls[0]?.[1].aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(32)
    expect(run).toHaveBeenCalledTimes(2)
    expect(done).toHaveBeenCalledExactlyOnceWith('meeting')
    start(null, run)
    start(null, run)
    expect(clear).toHaveBeenCalledOnce()
    start('meeting', run)
    stop()
    await vi.advanceTimersByTimeAsync(32)
    expect(done).toHaveBeenCalledOnce()
    start('meeting', run)
    await vi.advanceTimersByTimeAsync(32)
    expect(done).toHaveBeenCalledTimes(2)
  })
})

describe('laterSearch', () => {
  it('starts on the first input, combines quick edits and ignores a late answer', async () => {
    const delay = typingDelay(32)
    const done = vi.fn()
    const run = vi.fn((q: string) => Promise.resolve(q))
    const search = (q: string) => laterSearch(delay(), () => run(q), done)
    const drop = search('co')
    expect(run).toHaveBeenCalledWith('co')
    drop()
    await vi.advanceTimersByTimeAsync(10)
    const cancel = search('cof')
    await vi.advanceTimersByTimeAsync(20)
    cancel()
    search('coffee')
    await vi.advanceTimersByTimeAsync(31)
    expect(run).toHaveBeenCalledOnce()
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toHaveBeenCalledExactlyOnceWith('coffee')
    search('coffee shop')
    expect(run).toHaveBeenCalledWith('coffee shop')
  })

  it('aborts the request of a search that is dropped, and says nothing about it', async () => {
    const signals: AbortSignal[] = []
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      signals.push(init.signal as AbortSignal)
      return new Promise((_resolve, reject) =>
        init.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      )
    })
    const client = createHttpClient({ baseUrl: 'http://core', token: 't', version: '1' })
    const done = vi.fn()
    const failed = vi.fn()
    const search = (q: string) =>
      laterSearch(200, (signal) => client.search(q, { signal }), done, failed)

    const drop = search('cof')
    await vi.advanceTimersByTimeAsync(200)
    expect(signals[0]?.aborted).toBe(false)

    drop()
    search('coffee')
    await vi.advanceTimersByTimeAsync(200)

    expect(signals.map((s) => s.aborted)).toEqual([true, false])
    expect(done).not.toHaveBeenCalled()
    expect(failed).not.toHaveBeenCalled()
  })

  it('does not send a search that is dropped while typing', async () => {
    const run = vi.fn(() => Promise.resolve('x'))
    laterSearch(200, run, vi.fn())()
    await vi.advanceTimersByTimeAsync(500)
    expect(run).not.toHaveBeenCalled()
  })

  it('gives the result, or says that it failed', async () => {
    const done = vi.fn()
    const failed = vi.fn()
    laterSearch(1, () => Promise.resolve('found'), done, failed)
    laterSearch(1, () => Promise.reject(new Error('no')), done, failed)
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toHaveBeenCalledWith('found')
    expect(failed).toHaveBeenCalledOnce()
  })
})
