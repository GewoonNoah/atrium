import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chat } from '@/testing/fixtures'
import type { AppState } from '@/store/types'

type Listener = (s: AppState, before: AppState) => void
let state: AppState
let listeners: Listener[] = []
const change = (patch: Partial<AppState>): void => {
  const before = state
  state = { ...state, ...patch }
  for (const l of listeners) l(state, before)
}
vi.mock('@/store', () => ({
  useStore: {
    getState: () => state,
    subscribe: (l: Listener) => {
      listeners.push(l)
      return () => (listeners = listeners.filter((x) => x !== l))
    },
  },
}))
vi.mock('@/store/selectors', () => ({
  visibleConversations: (s: AppState) => Object.keys(s.chats).map((id) => ({ key: `chat:${id}` })),
}))
const { followAhead } = await import('./ahead')

let page: EventTarget & { visibilityState: string }
let atOnce = 0
let most = 0
const loadTimeline = vi.fn(async (key: string) => {
  change({ timelines: { ...state.timelines, [key]: { status: 'loading' } as never } })
  most = Math.max(most, (atOnce += 1))
  await new Promise((r) => setTimeout(r, 100))
  atOnce -= 1
})
const chats = (n: number, from = 0) =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${from + i}`, chat(`c${from + i}`)]))
let stop: () => void

beforeEach(() => {
  vi.useFakeTimers()
  loadTimeline.mockClear()
  listeners = []
  atOnce = most = 0
  page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  vi.stubGlobal('document', page)
  state = {
    chats: chats(50),
    timelines: {},
    loaded: true,
    copied: null,
    streamOpen: true,
    loadTimeline,
  } as unknown as AppState
})
afterEach(() => {
  stop()
  vi.useRealTimers()
})

describe('fetching chats ahead', () => {
  it('gets the top of the list, a few at a time and each once', async () => {
    stop = followAhead()
    await vi.advanceTimersByTimeAsync(5000)
    expect(loadTimeline.mock.calls.map(([k]) => k)).toEqual(
      Array.from({ length: 20 }, (_, i) => `chat:c${i}`),
    )
    expect(most).toBe(3)
  })

  it('gets a chat that comes to the top later', async () => {
    stop = followAhead()
    await vi.advanceTimersByTimeAsync(5000)
    change({ chats: { ...chats(1, 90), ...state.chats } })
    await vi.advanceTimersByTimeAsync(5000)
    expect(loadTimeline).toHaveBeenCalledTimes(21)
    expect(loadTimeline).toHaveBeenLastCalledWith('chat:c90')
  })

  it('waits for the connection, and while nobody looks', async () => {
    change({ streamOpen: false })
    stop = followAhead()
    await vi.advanceTimersByTimeAsync(5000)
    expect(loadTimeline).not.toHaveBeenCalled()
    page.visibilityState = 'hidden'
    change({ streamOpen: true })
    await vi.advanceTimersByTimeAsync(5000)
    expect(loadTimeline).not.toHaveBeenCalled()
    page.visibilityState = 'visible'
    page.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(loadTimeline).toHaveBeenCalledTimes(20)
  })
})
