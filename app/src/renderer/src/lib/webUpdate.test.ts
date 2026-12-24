import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/store', () => ({ useStore: { getState: () => ({}), setState: vi.fn() } }))
vi.mock('./web', () => ({ isWebVersion: true }))
const page = (id: string): string => `<head><meta name="atrium-build" content="${id} 1700"></head>`
vi.stubGlobal('document', { head: { innerHTML: page('aaa') } })
const { checkWebUpdate, ownBuild, readBuild, useWebUpdate } = await import('./webUpdate')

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
