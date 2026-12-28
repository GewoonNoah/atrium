import { describe, expect, it, vi } from 'vitest'

vi.mock('@/store', () => ({ useStore: { getState: () => ({ loadMail: () => undefined }) } }))
const load = vi.fn()
vi.mock('@/store/calendar', () => ({ useCalendar: { getState: () => ({ load, changed: load }) } }))
vi.mock('./account', () => ({ computers: vi.fn() }))
vi.mock('@/api/stream', () => ({
  openReconnectingStream: () => ({ close: () => undefined }),
}))
vi.mock('./runtime', () => ({ sessionEnded: vi.fn() }))
/** What each computer says about itself; without an answer it is off. */
const says: Record<string, Record<string, unknown> | undefined> = {}
/** Answers for the computer instead, with something else for each path. */
const desk: { fetch?: (path: string) => Promise<Response> } = {}
vi.mock('./tunnel', () => ({
  Tunnel: class {
    constructor(
      _session: unknown,
      public host: string,
    ) {}
    async fetch(path: string): Promise<Response> {
      if (this.host === 'desk' && desk.fetch) return desk.fetch(path)
      if (!says[this.host]) throw new Error('off')
      return new Response(JSON.stringify(says[this.host]))
    }
    listen(): Promise<never> {
      return new Promise(() => undefined)
    }
    close(): void {}
  },
}))
const { best, calendarsInCloud, isForHome, Home } = await import('./home')
const { computers } = await import('./account')
const { Tunnel } = await import('./tunnel')
const { useHome } = await import('@/lib/home')

describe('where mail comes from', () => {
  it('only takes mail and the window to the computer', () => {
    for (const path of [
      '/v1/mail/mailboxes',
      '/v1/mail/messages?q=a',
      '/v1/web',
      '/v1/web/window/ai',
    ])
      expect(isForHome(path), path).toBe(true)
    for (const path of ['/v1/chats', '/v1/media/a', '/v1/webhost/poll', '/v1/search?q=/v1/mail/'])
      expect(isForHome(path), path).toBe(false)
  })
  it('takes the computer that shows mail', () => {
    const at = (id: string, mail: 'here' | 'off' | 'old' | 'away') => ({ id, mail })
    expect(best([at('a', 'away'), at('b', 'off'), at('c', 'here'), at('d', 'here')])?.id).toBe('c')
    expect(best([at('a', 'away'), at('b', 'old'), at('c', 'off')])?.id).toBe('c')
    expect(best([])).toBeNull()
  })
})

describe('where calendars come from', () => {
  const cloud = { hasCalendar: true, calendars: false }
  it('takes the cloud when it has some, or when no computer has them', () => {
    expect(calendarsInCloud({ ...cloud, calendars: true }, { mail: 'here', calendars: true })).toBe(
      true,
    )
    expect(calendarsInCloud(cloud, { mail: 'off', calendars: true })).toBe(false)
    expect(calendarsInCloud(cloud, { mail: 'off', calendars: false })).toBe(true)
    expect(calendarsInCloud(cloud, { mail: 'away' })).toBe(true)
    expect(calendarsInCloud(cloud, null)).toBe(true)
    // It does not say it yet, so it may have some.
    expect(calendarsInCloud(cloud, { mail: 'off' })).toBe(false)
    // A cloud from before calendars.
    expect(calendarsInCloud({}, null)).toBe(false)
    expect(calendarsInCloud(null, null)).toBe(false)
  })

  it('goes along when they move to the cloud', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('localStorage', { getItem: () => null })
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => undefined })
    vi.mocked(computers).mockResolvedValue([{ id: 'desk', alwaysOn: false }] as never)
    says.cloud = { always_on: true, window: false, mail: false, has_calendar: true }
    says.cloud.calendars = false
    says.desk = { window: true, mail: false, has_calendar: true, calendars: true }
    const home = new Home({} as never, new Tunnel({} as never, 'cloud'))
    const at = (path: string): string => home.tunnelFor(path).host
    await home.look()
    expect(at('/v1/calendar/events?from=1')).toBe('desk')
    expect(at('/v1/chats')).toBe('cloud')

    load.mockClear()
    says.cloud.calendars = true
    says.desk.calendars = false
    await home.look()
    expect(at('/v1/calendar')).toBe('cloud')
    expect(at('/v1/mail/mailboxes')).toBe('desk')
    expect(load).toHaveBeenCalledTimes(1)

    // The computer goes off: nothing changes for the calendars.
    says.desk = undefined
    await home.look()
    expect(at('/v1/calendar')).toBe('cloud')
    expect(load).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })
})

describe('the chats of the computer beside those of the Cloud', () => {
  it('has them only when the person wants that', async () => {
    vi.mocked(computers).mockResolvedValue([{ id: 'desk', name: 'Desk' } as never])
    const events = { visibilityState: 'visible', addEventListener: () => undefined }
    vi.stubGlobal('document', events)
    const cloud = {
      host: 'cloud',
      fetch: async (path: string) =>
        Response.json(path === '/v1/health' ? { always_on: true } : [{ id: 'wa' }]),
    }
    desk.fetch = async (path) =>
      Response.json(path === '/v1/web' ? { window: false } : [{ id: 'sc' }])
    for (const [stored, want] of [
      [null, ['wa']],
      ['1', ['wa', 'sc']],
    ] as const) {
      vi.stubGlobal('localStorage', { getItem: () => stored })
      const home = new Home({} as never, cloud as never)
      await home.look()
      const res = await home.transport.fetch('/v1/accounts', { method: 'GET', headers: {} })
      expect(((await res.json()) as { id: string }[]).map((a) => a.id)).toEqual(want)
      expect(home.beside() !== null).toBe(stored === '1')
    }
    vi.unstubAllGlobals()
  })
})

describe('asking the computer for mail', () => {
  const flush = () => vi.advanceTimersByTimeAsync(0)
  it('looks often while it waits, and keeps an older computer apart', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => undefined })
    let info: Record<string, unknown> = { window: true, mail: false }
    const looks = vi.fn()
    const tunnel = {
      host: 'desk',
      fetch: async (path: string) => {
        if (path === '/v1/health') return new Response('{"always_on":false}')
        looks()
        return new Response(JSON.stringify(info))
      },
    }
    const home = new Home({} as never, tunnel as never)
    await home.look()
    expect(useHome.getState()).toMatchObject({ mail: 'off', ask: null })

    info = { ...info, mail_ask: 'none' }
    await home.look()
    expect(useHome.getState().ask).toBe('none')

    info = { ...info, mail_ask: 'waiting' }
    useHome.setState({ ask: 'waiting' }) // what the button does
    await flush()
    looks.mockClear()
    await vi.advanceTimersByTimeAsync(3000)
    expect(looks).toHaveBeenCalledTimes(1)

    info = { ...info, mail_ask: 'denied' }
    await vi.advanceTimersByTimeAsync(3000)
    expect(useHome.getState()).toMatchObject({ mail: 'off', ask: 'denied' })
    looks.mockClear()
    await vi.advanceTimersByTimeAsync(3000)
    expect(looks).not.toHaveBeenCalled()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
})
