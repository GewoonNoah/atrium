import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AtriumClient } from '@/api/client'
import { setClient } from '@/api/session'
import { chat, message } from '@/testing/fixtures'
import { createConversationActions } from './conversations'
import { emptyData } from './reducers'
import type { Get, Set } from './slice'
import type { AppState } from './types'

const key = 'chat:c1'
let state: AppState
let actions: ReturnType<typeof createConversationActions>
let client: { loadHistory: ReturnType<typeof vi.fn>; messages: ReturnType<typeof vi.fn> }

beforeEach(() => {
  state = {
    ...emptyData,
    chats: { c1: chat('c1') },
    messages: { c1: [message('m9', { timestamp: 900 })] },
    timelines: { [key]: { status: 'ready', hasMore: false, loadingMore: false } },
    historyEnd: {},
    showToast: vi.fn(),
  } as unknown as AppState
  client = {
    loadHistory: vi.fn(async () => ({ added: 1, more: true })),
    messages: vi.fn(async () => ({
      messages: [message('m1', { timestamp: 100 })],
      has_more: false,
    })),
  }
  setClient(client as unknown as AtriumClient)
  const set: Set = (partial) => {
    const next = typeof partial === 'function' ? partial(state) : partial
    state = { ...state, ...next }
  }
  const get: Get = () => state
  actions = createConversationActions(set, get)
  state = { ...state, ...actions }
})

describe('loadHistory', () => {
  it('shows what the network sent and can ask again', async () => {
    await actions.loadHistory(key)
    expect(state.messages.c1?.map((m) => m.id)).toEqual(['m1', 'm9'])
    expect(state.historyEnd).toEqual({})
  })

  it('remembers the end and does not ask the network again', async () => {
    client.loadHistory.mockResolvedValue({ added: 0, more: false })
    await actions.loadHistory(key)
    await actions.loadHistory(key)
    expect(state.historyEnd).toEqual({ c1: true })
    expect(client.loadHistory).toHaveBeenCalledTimes(1)
    // What the import brought in the meantime still has to show.
    expect(client.messages).toHaveBeenCalled()
  })

  it('lets the chat offer another try when it did not work', async () => {
    client.loadHistory.mockRejectedValue(new Error('This account is not connected right now'))
    await expect(actions.loadHistory(key)).rejects.toThrow('not connected')
    expect(state.historyEnd).toEqual({})
  })
})

describe('a person on two accounts', () => {
  // Everything recent is with account a1; the last message with a2 is much older.
  const stored = [
    ...Array.from({ length: 120 }, (_, i) => message(`a${i}`, { timestamp: 1000 + i })),
    ...Array.from({ length: 60 }, (_, i) =>
      message(`b${i}`, { chat_id: 'c2', timestamp: 100 + i }),
    ),
  ].sort((a, b) => a.timestamp - b.timestamp)

  beforeEach(() => {
    state = {
      ...state,
      chats: {
        c1: chat('c1', { contact_id: 'p1' }),
        c2: chat('c2', { contact_id: 'p1', account_id: 'a2' }),
      },
      messages: {},
      timelines: {},
    }
    client.messages.mockImplementation(
      async (q: { chatIds: string[]; before?: number; limit: number }) => {
        const all = stored.filter(
          (m) => q.chatIds.includes(m.chat_id) && m.timestamp < (q.before ?? Infinity),
        )
        return { messages: all.slice(-q.limit), has_more: all.length > q.limit }
      },
    )
  })

  it('loads the one that is picked, also when all it has is old', async () => {
    await actions.loadTimeline('c:p1')
    expect(state.messages.c2).toBeUndefined()
    await actions.loadTimeline('chat:c2')
    expect(state.messages.c2).toHaveLength(50)
    expect(state.timelines['chat:c2']).toMatchObject({ status: 'ready', hasMore: true, from: 110 })
    await actions.loadOlder('chat:c2')
    expect(state.messages.c2).toHaveLength(60)
    expect(state.timelines['chat:c2']?.hasMore).toBe(false)
  })

  it('skips nothing in the merged timeline after one was loaded further back', async () => {
    await actions.loadTimeline('c:p1')
    await actions.loadTimeline('chat:c2')
    await actions.loadOlder('c:p1')
    expect(state.messages.c1).toHaveLength(100)
    expect(state.timelines['c:p1']?.from).toBe(1020)
  })

  it('starts again when an account joins the conversation', async () => {
    const both = state.chats
    state = { ...state, chats: { c2: both.c2! } }
    await actions.loadTimeline('c:p1')
    expect(state.timelines['c:p1']?.from).toBe(110)
    state = { ...state, chats: both }
    await actions.loadTimeline('c:p1')
    expect(state.messages.c1).toHaveLength(50)
    expect(state.timelines['c:p1']?.from).toBe(1070)
  })

  it('asks the network only for the picked one', async () => {
    await actions.loadTimeline('chat:c2')
    await actions.loadHistory('chat:c2')
    expect(client.loadHistory.mock.calls).toEqual([['c2']])
  })
})

describe('closeConversation', () => {
  it('closes the chat, keeps the cursor on it and lets Back open it again', () => {
    state = { ...state, activeKey: key, soloKey: null, back: ['chat:c0'], ahead: ['chat:c2'] }
    expect(actions.closeConversation()).toBe(true)
    expect(state).toMatchObject({
      activeKey: null,
      cursorKey: key,
      back: ['chat:c0', key],
      ahead: [],
    })
    expect(actions.closeConversation()).toBe(false)
  })

  it('leaves the chat of a window for one chat open', () => {
    state = { ...state, activeKey: key, soloKey: key }
    expect(actions.closeConversation()).toBe(false)
    expect(state.activeKey).toBe(key)
  })
})
