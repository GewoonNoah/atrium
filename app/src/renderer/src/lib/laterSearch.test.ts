import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHttpClient } from '@/api/http'
import { laterSearch } from './laterSearch'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('laterSearch', () => {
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
