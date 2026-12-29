import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AtriumClient } from '@/api/client'
import { getClient, setClient } from '@/api/session'
import { chat, message } from '@/testing/fixtures'
import type { Get, Set } from './slice'
import { createStatusActions } from './status'
import type { AppState } from './types'

let state: AppState
let known: Record<string, number>
const markRead = vi.fn(async () => undefined)
const seeStatuses = vi.fn(async () => undefined)
const statusSeen = vi.fn(async () => known)

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() })
  known = {}
  setClient({ seeStatuses, statusSeen, markRead } as unknown as AtriumClient)
  const set = ((patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => {
    state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }
  }) as Set
  const get: Get = () => state
  state = { statusSeen: {}, chats: {}, messages: {}, ...createStatusActions(set, get) } as AppState
})

describe('what you looked at', () => {
  it('is told to the core once', () => {
    state.seeStatuses({ noor: 5 })
    state.seeStatuses({ noor: 4 })
    expect(state.statusSeen).toEqual({ noor: 5 })
    expect(seeStatuses.mock.calls).toEqual([[{ noor: 5 }]])
  })

  it('clears unread status chats without sending a receipt for the whole chat', () => {
    const direct = chat('dm', { unread_count: 3 })
    const seen = chat('read', { kind: 'status', unread_count: 0 })
    state.chats = {
      dm: direct,
      read: seen,
      a: chat('a', { kind: 'status', unread_count: 1 }),
      b: chat('b', { kind: 'status', unread_count: 2 }),
    }
    const before = state.chats
    state.seeStatuses({ noor: 5 })
    expect(markRead.mock.calls).toEqual([
      ['a', false],
      ['b', false],
    ])
    expect(state.chats.dm).toBe(direct)
    expect(state.chats.read).toBe(seen)
    expect(state.chats.a?.unread_count).toBe(0)
    expect(state.chats.b?.unread_count).toBe(0)
    expect(before.b?.unread_count).toBe(2)
  })

  it('comes together from the phone and from here', async () => {
    state.statusSeen = { noor: 5, kai: 5 }
    known = { noor: 9, alex: 3 }
    await state.readStatuses()
    expect(state.statusSeen).toEqual({ noor: 9, kai: 5, alex: 3 })
    expect(seeStatuses.mock.calls).toEqual([[{ kai: 5 }]])
  })

  it('stays here with a core that does not keep it', async () => {
    state.statusSeen = { noor: 5 }
    statusSeen.mockRejectedValueOnce(new Error('404'))
    await state.readStatuses()
    expect(state.statusSeen).toEqual({ noor: 5 })
  })
})

it('shares a refresh when reopening Status and releases it even on failure', async () => {
  const refresh = vi.fn(async () => undefined)
  getClient().refreshStatuses = refresh
  const first = state.loadStatuses()
  const again = state.loadStatuses()
  expect(state.statusBusy).toBe(true)
  await Promise.all([first, again])
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(statusSeen).toHaveBeenCalledTimes(2)
  expect(state.statusBusy).toBe(false)

  refresh.mockRejectedValueOnce(new Error('offline'))
  await expect(state.loadStatuses()).rejects.toThrow('offline')
  expect(state.statusBusy).toBe(false)
  await state.loadStatuses()
  expect(refresh).toHaveBeenCalledTimes(3)
})

it('keeps a file that arrived while the list of updates was being refreshed', async () => {
  const photo = { id: '', url: '', name: 'story.jpg', kind: 'image', mime: 'image/jpeg' } as const
  const waiting = message('first', {
    attachments: [{ ...photo, state: 'queued', retry_ref: 'file' }],
  })
  const ready = message('first', { attachments: [{ ...photo, id: 'photo', url: '/photo' }] })
  const second = message('second')
  state.chats = { c1: chat('c1', { kind: 'status' }) }
  state.messages = { c1: [waiting] }
  getClient().messages = async () => {
    // The stream delivers the photo before the older answer comes back.
    state.messages = { c1: [ready] }
    return { messages: [waiting, second], has_more: false }
  }
  await state.readStatuses()
  expect(state.messages.c1).toEqual([ready, second])
})
