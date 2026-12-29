import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AtriumClient } from '@/api/client'
import { setClient } from '@/api/session'
import type { Receipt } from '@/api/types'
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
  state = { chats, showToast: vi.fn(), prefs: defaultPrefs, settled: true } as unknown as AppState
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

describe('markDone', () => {
  it('marks the chat as read and done up to its last message, and can be undone', () => {
    const markRead = vi.fn(async () => undefined)
    setClient({ ...client, markRead } as unknown as AtriumClient)
    const last_message = { sender_name: 'X', is_me: false, text: 'hi', timestamp: 5 }
    const chats = { c0: chat('c0', { unread_count: 2, last_message }) }
    state = { ...state, ...actions, chats }
    actions.markDone('chat:c0')
    expect(state.chats.c0).toMatchObject({ done_at: 5, unread_count: 0 })
    expect(markRead).toHaveBeenCalledTimes(1)
    const [, options] = vi.mocked(state.showToast).mock.calls[0] ?? []
    options?.undo?.()
    expect(state.chats.c0?.done_at).toBeNull()
  })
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

  it('keeps what came in while the change that failed was on its way', async () => {
    client.patchChat.mockImplementationOnce(async () => {
      const c0 = state.chats.c0
      if (c0) state = { ...state, chats: { ...state.chats, c0: { ...c0, unread_count: 7 } } }
      throw new Error('offline')
    })
    await actions.patchChats(['c0'], { archived: true })
    expect(state.chats.c0).toMatchObject({ archived: false, unread_count: 7 })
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

describe('removeChat', () => {
  it('closes the chat, also when the news that it is gone is faster than the answer', async () => {
    state = { ...state, contacts: {}, accounts: {}, labels: {}, activeKey: 'chat:c0' }
    let answer: () => void = () => undefined
    const run = new Promise<void>((resolve) => (answer = resolve))
    const done = actions.removeChat(run, 'c0', 'Deleted')
    const { c0: _gone, ...rest } = state.chats
    state = { ...state, chats: rest }
    answer()
    await done
    expect(state.activeKey).toBeNull()
  })
})

describe('loadReceipts', () => {
  it('keeps what came in while the answer was on its way', async () => {
    const read = (person_id: string, read_up_to: number): Receipt => ({
      chat_id: 'c0',
      person_id,
      name: person_id,
      read_up_to,
    })
    state = { ...state, receipts: { c0: { ann: read('ann', 9), bob: read('bob', 1) } } }
    const receipts = vi.fn(async () => [read('ann', 5), read('bob', 4), read('cas', 2)])
    setClient({ ...client, receipts } as unknown as AtriumClient)
    actions.loadReceipts(['c0'])
    await vi.waitFor(() => expect(state.receipts.c0?.cas?.read_up_to).toBe(2))
    expect(state.receipts.c0?.ann?.read_up_to).toBe(9)
    expect(state.receipts.c0?.bob?.read_up_to).toBe(4)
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

describe('readAll', () => {
  it('updates all confirmed conversations together, respecting per-chat privacy and later arrivals', () => {
    const markRead = vi.fn(async () => undefined)
    setClient({ ...client, markRead } as unknown as AtriumClient)
    const chats = {
      a: chat('a', { unread_count: 2, contact_id: 'p' }),
      b: chat('b', { unread_count: 3, contact_id: 'p', mentions: 1 }),
      c: chat('c', { unread_count: 1, archived: true }),
      d: chat('d', { unread_count: 1 }),
    }
    state = {
      ...state,
      chats,
      contacts: {},
      tab: 'groups',
      prefs: { ...defaultPrefs, hideReceipts: false, chats: { 'c:p': { incognito: true } } },
    }
    const change = vi.fn()
    const { readAll } = createConversationActions(
      (partial) => {
        change()
        state = { ...state, ...(typeof partial === 'function' ? partial(state) : partial) }
      },
      () => state,
    )
    readAll(new Set(['c:p', 'chat:c', 'chat:gone']))
    expect(change).toHaveBeenCalledOnce()
    expect(markRead.mock.calls).toEqual([
      ['a', false],
      ['b', false],
      ['c', true],
    ])
    expect(state.chats.b).toMatchObject({ unread_count: 0, mentions: 0 })
    expect(state.chats.d).toBe(chats.d)
    expect(chats.a.unread_count).toBe(2)
  })

  it('keeps the inbox menu scoped to the visible list', () => {
    const markRead = vi.fn(async () => undefined)
    setClient({ ...client, markRead } as unknown as AtriumClient)
    const chats = {
      a: chat('a', { unread_count: 1 }),
      b: chat('b', { unread_count: 2, kind: 'group' }),
      c: chat('c', { unread_count: 3, kind: 'group', archived: true }),
    }
    state = { ...state, chats, contacts: {}, tab: 'groups', labels: {}, drafts: {} }
    actions.readAll()
    expect(markRead).toHaveBeenCalledOnce()
    expect(markRead).toHaveBeenCalledWith('b', true)
    expect(state.chats.a).toBe(chats.a)
    expect(state.chats.c).toBe(chats.c)
  })
})
