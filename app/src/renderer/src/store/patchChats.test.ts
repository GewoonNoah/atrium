import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AtriumClient } from '@/api/client'
import { setClient } from '@/api/session'
import { defaultPrefs } from '@/lib/prefs'
import { chat } from '@/testing/fixtures'
import { createConversationActions } from './conversations'
import type { Get, Set } from './slice'
import type { AppState } from './types'

let state: AppState
let actions: ReturnType<typeof createConversationActions>
let client: { patchChat: ReturnType<typeof vi.fn>; patchChats: ReturnType<typeof vi.fn> }

beforeEach(() => {
  const chats = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`c${i}`, chat(`c${i}`)]))
  state = { chats, showToast: vi.fn(), prefs: defaultPrefs } as unknown as AppState
  client = {
    patchChat: vi.fn(async () => chat('c0')),
    patchChats: vi.fn(async (ids: string[]) => ({
      results: ids.map((id) => ({
        id,
        ok: id !== 'c3',
        error: id === 'c3' ? 'not_found' : undefined,
      })),
    })),
  }
  setClient(client as unknown as AtriumClient)
  const set: Set = (partial) => {
    const next = typeof partial === 'function' ? partial(state) : partial
    state = { ...state, ...next }
  }
  const get: Get = () => state
  actions = createConversationActions(set, get)
})

describe('patchChats', () => {
  it('sends many chats in one request and rolls back only the ones that failed', async () => {
    const ids = ['c0', 'c1', 'c2', 'c3', 'c4']
    const done = actions.patchChats(ids, { archived: true })
    expect(state.chats.c0?.archived).toBe(true) // optimistic, before the answer
    await done
    expect(client.patchChats).toHaveBeenCalledTimes(1)
    expect(client.patchChat).not.toHaveBeenCalled()
    expect(state.chats.c3?.archived).toBe(false) // rolled back
    expect(state.chats.c4?.archived).toBe(true)
    expect((state.showToast as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toBe(
      '1 of 5 chats could not be changed.',
    )
  })

  it('undo is the same single request the other way round', async () => {
    const ids = ['c0', 'c1', 'c2']
    await actions.patchChats(ids, { archived: true })
    await actions.patchChats(ids, { archived: false })
    expect(client.patchChats).toHaveBeenCalledTimes(2)
    expect(client.patchChats.mock.calls[1]?.[1]).toEqual({ archived: false })
    expect(state.chats.c1?.archived).toBe(false)
  })

  it('uses the single route for one chat, and rolls back when the whole request fails', async () => {
    await actions.patchChats(['c0'], { pinned: true })
    expect(client.patchChat).toHaveBeenCalledTimes(1)
    client.patchChats.mockRejectedValueOnce(new Error('offline'))
    await actions.patchChats(['c1', 'c2'], { archived: true })
    expect(state.chats.c1?.archived).toBe(false)
    expect(state.chats.c2?.archived).toBe(false)
  })

  it('repeats pin and mute on the network only when the setting is on', async () => {
    const mirrored = (): unknown[] => client.patchChat.mock.calls.map((c) => c[2])
    await actions.patchChats(['c0'], { pinned: true })
    state = { ...state, prefs: { ...defaultPrefs, mirror: true } }
    await actions.patchChats(['c0'], { pinned: false })
    await actions.patchChats(['c0'], { muted_until: null })
    await actions.patchChats(['c0'], { archived: true })
    expect(mirrored()).toEqual([false, true, true, false])
  })
})

describe('changeSelected', () => {
  const select = (...keys: string[]): void => {
    state = { ...state, tab: 'all', drafts: {}, contacts: {}, accounts: {}, labels: {} } as AppState
    state = {
      ...state,
      selected: keys.map((k) => `chat:${k}`),
      cursorKey: null,
      activeKey: null,
      patchChats: actions.patchChats,
    }
  }
  const undo = (): void =>
    (state.showToast as ReturnType<typeof vi.fn>).mock.lastCall?.[1].undo() as void

  it('archives only the selected chats, closes the open one and can be undone', () => {
    select('c0', 'c1')
    state = { ...state, activeKey: 'chat:c0' }
    actions.changeSelected('archive')
    expect(client.patchChats.mock.calls[0]?.[0].toSorted()).toEqual(['c0', 'c1'])
    expect(state.chats.c0?.archived).toBe(true)
    expect(state.chats.c2?.archived).toBe(false)
    expect(state.activeKey).toBeNull()
    expect(state.selected).toEqual([])
    undo()
    expect(state.chats.c1?.archived).toBe(false)
  })

  it('marks them as read too when that is chosen', () => {
    const markRead = vi.fn(async () => undefined)
    setClient({ ...client, markRead } as unknown as AtriumClient)
    select('c0', 'c1')
    state.chats = { ...state.chats, c0: { ...chat('c0'), unread_count: 2 } }
    actions.changeSelected('archive')
    expect(markRead).not.toHaveBeenCalled()
    select('c0', 'c1')
    state.chats = { ...state.chats, c0: { ...chat('c0'), unread_count: 2 }, c1: chat('c1') }
    state = { ...state, prefs: { ...defaultPrefs, readOnArchive: true, hideReceipts: true } }
    actions.changeSelected('archive')
    expect(markRead.mock.calls).toEqual([['c0', false]]) // privately, as in the settings
    expect(state.chats.c0?.unread_count).toBe(0)
  })

  it('leaves out a selected chat that is no longer in the list', () => {
    select('c0', 'c1', 'c2')
    state.chats = { ...state.chats, c2: { ...chat('c2'), archived: true } }
    actions.changeSelected('mute')
    expect(client.patchChats.mock.calls[0]?.[0].toSorted()).toEqual(['c0', 'c1'])
  })

  it('mutes the ones that are not muted yet, so undo keeps the others muted', () => {
    select('c0', 'c1', 'c2')
    state.chats = { ...state.chats, c0: { ...chat('c0'), muted_until: -1 } }
    actions.changeSelected('mute')
    expect(state.chats.c1?.muted_until).toBe(-1)
    undo()
    expect(state.chats.c1?.muted_until).toBeNull()
    expect(state.chats.c0?.muted_until).toBe(-1)
  })
})
