import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, type AtriumClient } from '@/api/client'
import { setClient } from '@/api/session'
import type { Message } from '@/api/types'
import { defaultPrefs } from '@/lib/prefs'
import { chat, message } from '@/testing/fixtures'
import { createConversationActions } from './conversations'
import { applyEvents, emptyData, showMessage } from './reducers'
import type { Get, Set } from './slice'
import type { AppState } from './types'

const key = 'c:p1'
let state: AppState
let actions: ReturnType<typeof createConversationActions>
let client: Record<'messages' | 'message' | 'markRead' | 'chat', ReturnType<typeof vi.fn>>

/** A thousand messages over two accounts of one person, one a second. */
const stored: Message[] = Array.from({ length: 1000 }, (_, i) =>
  message(`m${i}`, { chat_id: i % 2 ? 'c2' : 'c1', timestamp: 1000 + i }),
)

/** Pages like the core does. */
async function page(q: {
  chatIds: string[]
  before?: number
  after?: number
  around?: number
  limit: number
}) {
  const all = stored.filter((m) => q.chatIds.includes(m.chat_id))
  const older = (before: number, limit: number) =>
    all.filter((m) => m.timestamp < before).slice(-limit)
  const newer = (after: number, limit: number) =>
    all.filter((m) => m.timestamp > after).slice(0, limit)
  const list = q.around
    ? [...older(q.around, q.limit / 2), ...newer(q.around - 1, q.limit / 2)]
    : q.after
      ? newer(q.after, q.limit)
      : older(q.before ?? Infinity, q.limit)
  return {
    messages: list,
    has_more: all[0]!.timestamp < list[0]!.timestamp,
    has_newer: all.at(-1)!.timestamp > list.at(-1)!.timestamp,
  }
}

const ids = (list: Message[] | undefined): string[] => (list ?? []).map((m) => m.id)
const toasts = (): unknown[] => vi.mocked(state.showToast).mock.calls.map((c) => c[0])
const live = (): string[] => [...ids(state.messages.c1), ...ids(state.messages.c2)]

beforeEach(async () => {
  state = {
    ...emptyData,
    chats: {
      c1: chat('c1', { contact_id: 'p1', unread_count: 3 }),
      c2: chat('c2', { contact_id: 'p1', account_id: 'a2' }),
    },
    contacts: {},
    accounts: {},
    timelines: {},
    historyEnd: {},
    drafts: {},
    labels: {},
    prefs: defaultPrefs,
    mail: { beside: false, openId: null, boxes: [] },
    back: [],
    ahead: [],
    selected: [],
    side: null,
    activeKey: null,
    openedUnread: 0,
    unreadHeld: null,
    jumps: 0,
    soloKey: null,
    networkFilter: null,
    accountFilter: null,
    showToast: vi.fn(),
  } as unknown as AppState
  client = {
    messages: vi.fn(page),
    message: vi.fn(async (id: string) => {
      const found = stored.find((m) => m.id === id)
      if (!found) throw new ApiError(404, 'not_found', 'Not found')
      return found
    }),
    markRead: vi.fn(async () => undefined),
    chat: vi.fn(async () => {
      throw new ApiError(404, 'not_found', 'Not found')
    }),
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

const jump = (id: string): Promise<void> =>
  actions.openMessage({ id, chat_id: stored.find((m) => m.id === id)?.chat_id ?? 'c1' })

describe('a jump far back', () => {
  beforeEach(() => jump('m100'))

  it('shows a window around the message, apart from the newest messages', () => {
    expect(ids(state.past?.messages)).toEqual(ids(stored.slice(50, 150)))
    expect(state.past).toMatchObject({ key, hasMore: true, from: 1050, to: 1149 })
    expect(state.highlightId).toBe('m100')
    expect(live()).toHaveLength(50)
    expect(state.timelines[key]?.from).toBe(1950)
    // Three requests, however far back it is.
    expect(client.messages.mock.calls.length).toBeLessThanOrEqual(3)
  })

  it('reads nothing', () => {
    expect(client.markRead).not.toHaveBeenCalled()
    expect(state.unreadHeld).toBe(key)
    expect(state.chats.c1?.unread_count).toBe(3)
    // The end of the old messages is not the end of the chat.
    actions.sawLatest()
    expect(client.markRead).not.toHaveBeenCalled()
  })

  it('keeps new messages out of the gap, and takes changes to old ones', () => {
    const added = message('new', { chat_id: 'c1', timestamp: 5000 })
    const edited = { ...stored[100]!, text: 'edited' }
    state = {
      ...state,
      ...applyEvents(state, [
        { seq: 1, type: 'message.upserted', data: added },
        { seq: 2, type: 'message.upserted', data: edited },
        { seq: 3, type: 'message.removed', data: { id: 'm101', chat_id: 'c2' } },
      ]),
    }
    expect(ids(state.past?.messages)).not.toContain('new')
    expect(ids(state.past?.messages)).not.toContain('m101')
    expect(state.past?.messages.find((m) => m.id === 'm100')?.text).toBe('edited')
    expect(ids(state.messages.c1)).toContain('new')
  })

  it('keeps the answer to a reaction out of the newest messages', () => {
    const reacted = { ...stored[100]!, text: 'liked' }
    state = { ...state, ...showMessage(state, reacted) }
    expect(live()).not.toContain('m100')
    expect(state.past?.messages.find((m) => m.id === 'm100')?.text).toBe('liked')
  })

  it('pages both ways and joins the newest messages at the end', async () => {
    await actions.loadPast(false)
    expect(ids(state.past?.messages)).toEqual(ids(stored.slice(0, 150)))
    expect(state.past?.hasMore).toBe(false)
    await actions.loadPast(true)
    expect(ids(state.past?.messages)).toEqual(ids(stored.slice(0, 200)))

    for (let i = 0; i < 40 && state.past; i += 1) await actions.loadPast(true)
    expect(state.past).toBeNull()
    expect(live()).toHaveLength(1000)
    expect(state.timelines[key]).toMatchObject({ from: 1000, hasMore: false })
    // The timeline stays where it is, and what is below is still to be read.
    expect(state.jumps).toBe(1)
    expect(state.openedUnread).toBe(3)
    expect(client.markRead).not.toHaveBeenCalled()
    actions.sawLatest()
    expect(client.markRead).toHaveBeenCalledWith('c1', true)
    expect(state.unreadHeld).toBeNull()
  })

  it('goes back to the latest messages, which are then read', () => {
    actions.toLatest()
    expect(state).toMatchObject({ past: null, unreadHeld: null, openedUnread: 3, jumps: 2 })
    expect(client.markRead).toHaveBeenCalledWith('c1', true)
  })

  it('ends when the chat is opened again from the list', () => {
    actions.openConversation(key)
    expect(state.past).toBeNull()
    expect(client.markRead).toHaveBeenCalled()
  })

  it('stays when the next jump lands in it', async () => {
    await jump('m120')
    expect(state.highlightId).toBe('m120')
    expect(state.jumps).toBe(1)
    // Not looked up again.
    expect(client.message).toHaveBeenCalledTimes(1)
  })

  it('makes way for a jump to a recent message', async () => {
    await jump('m990')
    expect(state.past).toBeNull()
    expect(state.highlightId).toBe('m990')
    expect(client.markRead).toHaveBeenCalled()
  })
})

describe('other jumps', () => {
  it('pages back to a near message and reads the chat', async () => {
    await jump('m800')
    expect(state.past).toBeNull()
    expect(live()).toHaveLength(250)
    expect(state.timelines[key]?.from).toBe(1750)
    expect(state.highlightId).toBe('m800')
    expect(client.markRead).toHaveBeenCalledWith('c1', true)
  })

  it('needs no window when the message is near the start', async () => {
    client.messages.mockImplementation(async (q) => {
      const result = await page(q)
      return q.around ? { ...result, has_newer: false } : result
    })
    await jump('m100')
    expect(state.past).toBeNull()
  })

  it('says so when the message is gone', async () => {
    await actions.openMessage({ id: 'gone', chat_id: 'c1' })
    expect(toasts()).toEqual(['This message no longer exists'])
    expect(state.highlightId).toBeNull()
    expect(client.markRead).toHaveBeenCalled()
  })

  it('says so when its chat is gone', async () => {
    await actions.openMessage({ id: 'gone', chat_id: 'c9' })
    expect(toasts()).toEqual(['This message no longer exists'])
  })

  it('pages all the way back with a core that cannot make a window', async () => {
    client.messages.mockImplementation(async (q) => {
      const { messages, has_more } = await page({ ...q, around: undefined })
      return { messages, has_more }
    })
    await jump('m100')
    expect(state.past).toBeNull()
    expect(state.highlightId).toBe('m100')
    expect(state.timelines[key]?.from).toBeLessThanOrEqual(1100)
    // Everything from the message up to the newest, without a gap.
    expect(live().length).toBeGreaterThanOrEqual(900)
    expect(toasts()).toEqual([])
  })

  it('drops the answers once another chat is opened', async () => {
    state = { ...state, chats: { ...state.chats, c3: chat('c3') } }
    const under = jump('m100')
    actions.openConversation('chat:c3')
    await under
    expect(state.past).toBeNull()
    expect(state.activeKey).toBe('chat:c3')
  })
})
