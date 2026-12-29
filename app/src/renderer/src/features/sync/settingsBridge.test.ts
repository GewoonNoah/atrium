import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, type AtriumClient, type StreamHandlers } from '@/api/client'
import { setClient } from '@/api/session'
import type { StreamEvent } from '@/api/types'
import { defaultPrefs } from '@/lib/prefs'
import { useStore } from '@/store'
import { chat } from '@/testing/fixtures'
import { startSettingsBridge } from './settingsBridge'
import { resetSyncStateForTests } from './syncState'

vi.hoisted(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  vi.stubGlobal('location', { search: '' })
  vi.stubGlobal('document', { activeElement: null })
  vi.stubGlobal('HTMLTextAreaElement', class {})
  vi.stubGlobal('HTMLInputElement', class {})
})

let doc: Record<string, unknown>
let stream: StreamHandlers
let stop: () => void
const markRead = vi.fn(async () => undefined)
const put = vi.fn<(changes: unknown, from: string) => Promise<void>>(async () => undefined)
const settings = vi.fn(async () => doc)
const loadAll = vi.fn(async () => undefined)

const say = (type: string, data: unknown): void => stream.onEvent({ type, data } as StreamEvent)
const wait = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
const privately = (id: string): boolean | undefined =>
  useStore.getState().prefs.chats[`chat:${id}`]?.incognito
const read = (id: string): void => useStore.getState().markConversationRead(`chat:${id}`)

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  resetSyncStateForTests()
  doc = {}
  settings.mockImplementation(async () => doc)
  setClient({
    syncStatus: async () => ({ device_settings: false }),
    syncChatKeys: async () => ({ c1: 'k1', c2: 'k2' }),
    syncSettings: settings,
    syncBackgrounds: async () => [],
    syncPutSettings: put,
    markRead,
    openStream: (handlers: StreamHandlers) => {
      stream = handlers
      return { close: () => undefined }
    },
  } as unknown as AtriumClient)
  useStore.setState({
    chats: { c1: chat('c1', { unread_count: 2 }) },
    contacts: {},
    drafts: {},
    prefs: defaultPrefs,
    settled: false,
    loadAll,
  })
  stop = startSettingsBridge()
})
afterEach(() => {
  stop()
  vi.useRealTimers()
})

describe('before the settings are in', () => {
  it('tells nobody that a chat was read, and then does what the settings say', async () => {
    doc = { 'chatpref:k1': { incognito: true } }
    read('c1')
    expect(useStore.getState().chats.c1?.unread_count).toBe(0) // on the screen it is read
    expect(markRead).not.toHaveBeenCalled()
    say('hello', { resync: false })
    await wait()
    expect(markRead.mock.calls).toEqual([['c1', false]])
  })

  it('tells it after all when the chat is not private', async () => {
    read('c1')
    say('hello', { resync: false })
    await wait()
    expect(markRead.mock.calls).toEqual([['c1', true]])
  })

  it('keeps trying when they could not be read', async () => {
    doc = { 'pref:hideReceipts': true }
    settings.mockRejectedValueOnce(new ApiError(503, 'offline', 'Offline'))
    read('c1')
    say('hello', { resync: false })
    await wait()
    expect(useStore.getState().settled).toBe(false)
    await wait(3000)
    expect(markRead.mock.calls).toEqual([['c1', false]])
  })

  it('does not wait for a core without sync', async () => {
    settings.mockRejectedValue(new ApiError(404, 'not_found', 'Not found'))
    say('hello', { resync: false })
    await wait()
    expect(useStore.getState().settled).toBe(true)
  })
})

describe('another screen on the same Atrium', () => {
  beforeEach(async () => {
    say('hello', { resync: false })
    await wait()
  })
  const change = (changes: unknown, from = 'other'): void =>
    say('sync.settings.here', { changes, from })

  it('is followed at once, without loading everything again or sending it back', async () => {
    change({ 'chatpref:k1': { incognito: true } })
    expect(privately('c1')).toBe(true)
    read('c1')
    expect(markRead.mock.calls).toEqual([['c1', false]])
    await wait(10_000)
    expect(put).not.toHaveBeenCalled()
    expect(loadAll).not.toHaveBeenCalled()
    change({ 'chatpref:k1': null })
    expect(privately('c1')).toBeUndefined()
  })

  it('leaves alone what changed here after its own change went out', async () => {
    useStore.getState().setPref('accent', '#111111')
    await wait(1500)
    const [changes, me] = put.mock.calls[0] ?? []
    expect(changes).toEqual({ 'pref:accent': '#111111' })
    useStore.getState().setPref('accent', '#222222')
    change(changes, me)
    expect(useStore.getState().prefs.accent).toBe('#222222')
  })

  it('hears at once that a chat is read privately', async () => {
    useStore.getState().setChatPref('chat:c1', { incognito: true })
    await wait()
    expect(put.mock.calls[0]?.[0]).toEqual({ 'chatpref:k1': { incognito: true } })
  })

  it('counts for an older chat as soon as that is on the screen', () => {
    change({ 'chatpref:k2': { incognito: true } })
    expect(privately('c2')).toBeUndefined()
    useStore.getState().adoptChats([chat('c2', { unread_count: 1 })])
    read('c2')
    expect(markRead.mock.calls).toEqual([['c2', false]])
  })

  it('reads the settings again when changes were missed', async () => {
    doc = { 'chatpref:k1': { incognito: true } }
    say('hello', { resync: true })
    read('c1')
    expect(markRead).not.toHaveBeenCalled()
    await wait()
    expect(markRead.mock.calls).toEqual([['c1', false]])
  })
})
