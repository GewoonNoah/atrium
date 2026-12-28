import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaneApi } from './split'

const stored = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => stored.set(k, v),
  removeItem: (k: string) => stored.delete(k),
})
const window_ = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }) })
vi.stubGlobal('window', Object.assign(window_, { parent: window_ }))
vi.stubGlobal('location', { search: '' })
vi.stubGlobal('document', { querySelector: () => null, hasFocus: () => true })

const { useStore } = await import('@/store')
const { closePane, openPanes, paneFor, readPanes, resized, splitHost, startSplit, useSplit } =
  await import('./split')
type Pane = ReturnType<typeof openPanes>[number]

const pane = (id: string, view = 'inbox', size = 1): Pane => ({
  id,
  start: { view },
  place: { view },
  title: '',
  size,
})
const api = (patch: Partial<PaneApi> = {}): PaneApi => ({
  run: vi.fn(),
  focus: vi.fn(),
  stays: () => null,
  flush: vi.fn(),
  sending: () => false,
  busy: () => false,
  calling: () => false,
  ...patch,
})

describe('the panes that are kept', () => {
  it('come back only when there are at least two', () => {
    const kept = [{ place: { view: 'inbox', key: 'c:1' }, size: 2 }, { place: { view: 'mail' } }]
    expect(readPanes(JSON.stringify(kept))).toEqual([
      { place: { view: 'inbox', key: 'c:1' }, size: 2 },
      { place: { view: 'mail' }, size: 1 },
    ])
    expect(readPanes(JSON.stringify(kept.slice(1)))).toEqual([])
    for (const bad of [null, '{', '{}', '[null]']) expect(readPanes(bad)).toEqual([])
    expect(readPanes(JSON.stringify(Array(9).fill(null)))).toHaveLength(4)
  })
})

describe('the borders', () => {
  it('move width from one page to the next, and leave the smallest width', () => {
    const panes = [pane('a'), pane('b'), pane('c', 'mail', 2)]
    const sizes = (by: number): number[] =>
      resized(panes, 'a', by, 0.1).map((p) => Number(p.size.toFixed(6)))
    expect(sizes(0.1)).toEqual([1.4, 0.6, 2])
    expect(sizes(0.9)).toEqual([1.6, 0.4, 2])
    expect(resized(panes, 'c', 0.1, 0.1)).toBe(panes)
  })
})

describe('which page gets it', () => {
  it('prefers the one in use, and else one that shows that kind of page', () => {
    const s = { panes: [pane('a'), pane('b', 'mail'), pane('c')], focused: 'c' }
    expect(paneFor('openChat', s)?.id).toBe('c')
    expect(paneFor('openMessageMail', s)?.id).toBe('b')
    expect(paneFor('openSettings', s)?.id).toBe('c')
    expect(paneFor('openChat', { ...s, focused: 'b' })?.id).toBe('a')
  })
})

describe('a split screen', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    stored.clear()
    startSplit({ handsfree: vi.fn(), reload: vi.fn() })
  })
  it('opens, passes on what the window has to open, and closes to the page that is left', async () => {
    const openChat = useStore.getState().openChat
    splitHost()?.openBeside({ view: 'mail' })
    const [chats, mail] = openPanes()
    expect([chats?.place.view, mail?.place.view]).toEqual(['inbox', 'mail'])
    expect(readPanes(stored.get('atrium.split') ?? null)).toHaveLength(2)

    // It was not there yet, so it gets this as soon as it is.
    useStore.getState().openChat('chat-1')
    const left = api()
    splitHost()?.join(chats?.id ?? '', left)
    expect(left.run).toHaveBeenCalledWith('openChat', ['chat-1'], undefined)

    const calling = api({ stays: () => 'End the call first.' })
    splitHost()?.join(mail?.id ?? '', calling)
    expect(closePane(mail?.id ?? '')).toBe(false)
    expect(openPanes()).toHaveLength(2)

    splitHost()?.join(mail?.id ?? '', api())
    expect(closePane(mail?.id ?? '')).toBe(true)
    expect(openPanes()).toHaveLength(0)
    expect(left.flush).toHaveBeenCalled()
    expect(useStore.getState().openChat).toBe(openChat)
    expect(stored.has('atrium.split')).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(useSplit.getState().panes).toEqual([])
  })
  it('has four pages at most', () => {
    for (let i = 0; i < 6; i++) splitHost()?.openBeside({ view: 'calendar' })
    expect(openPanes()).toHaveLength(4)
  })
})
