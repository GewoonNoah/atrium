/**
 * Getting to a message that can be far back. A near one is added to the newest messages by paging
 * back to it. A far one is shown in a window of its own (`past`), which pages both ways and becomes
 * part of the newest messages once it reaches them.
 */
import { ApiError } from '@/api/client'
import { getClient } from '@/api/session'
import type { Message } from '@/api/types'
import { upsertMessages, type PastWindow } from './reducers'
import { conversationByKey, mergeTimeline } from './selectors'
import type { Get, Set } from './slice'
import type { Actions, AppState, TimelineMeta } from './types'

type JumpActions = Pick<Actions, 'openMessage' | 'loadPast' | 'toLatest' | 'sawLatest'>

/** One page back from what is loaded counts as near. */
const NEAR = 200
/** The window: about half before the message and half from it on. */
const WINDOW = 100
const PAGE = 50
/** How far back a core without windows is paged, in pages of NEAR. */
const OLD_PAGES = 50

/** The jump that is under way. A later one, or going elsewhere, makes its answers count no more. */
let latest = 0
let under = 0

export const cancelJump = (): void => {
  latest += 1
  under = 0
}

export const chatKey = (chatId: string): string => `chat:${chatId}`

export const chatsMark = (chatIds: string[]): string => [...chatIds].sort().join(' ')

const unreadOf = (s: AppState, key: string): number =>
  conversationByKey(s, key, Date.now())?.unread ?? 0

/**
 * The newest messages, now loaded back to the first of `list`, which runs up to what was there.
 * Also for the timelines of one account on its own.
 */
function joined(
  s: AppState,
  key: string,
  chatIds: string[],
  list: Message[],
  hasMore: boolean,
): Pick<AppState, 'messages' | 'timelines'> {
  // What is there already is as new or newer: the news of a change went to it.
  const known = new Set(chatIds.flatMap((id) => (s.messages[id] ?? []).map((m) => m.id)))
  const from = list[0]?.timestamp
  const reached = (meta?: TimelineMeta): Partial<TimelineMeta> =>
    from !== undefined && (meta?.from === undefined || from < meta.from) ? { hasMore, from } : {}
  const timelines = {
    ...s.timelines,
    [key]: {
      hasMore,
      ...s.timelines[key],
      ...reached(s.timelines[key]),
      status: 'ready' as const,
      loadingMore: false,
      chats: chatsMark(chatIds),
    },
  }
  for (const lane of chatIds.map(chatKey)) {
    const meta = s.timelines[lane]
    if (meta && lane !== key) timelines[lane] = { ...meta, ...reached(meta) }
  }
  const messages = upsertMessages(
    s.messages,
    list.filter((m) => !known.has(m.id)),
  )
  return { messages, timelines }
}

/** The pages of the window and what it had, which the news kept up to date. */
function withPage(past: PastWindow, page: Message[]): Message[] {
  const known = new Set(past.messages.map((m) => m.id))
  return mergeTimeline([past.messages, page.filter((m) => !known.has(m.id))])
}

interface Page {
  messages: Message[]
  has_more: boolean
}

/** What a core without windows can do: page back from `page` until the moment, with a ceiling. */
async function pageBack(
  chatIds: string[],
  page: Page,
  until: number,
  stale: () => boolean,
): Promise<Page> {
  let { messages, has_more } = page
  for (let i = 1; i < OLD_PAGES && has_more && !stale(); i += 1) {
    const before = messages[0]?.timestamp
    if (before === undefined || before <= until) break
    const next = await getClient().messages({ chatIds, before, limit: NEAR })
    messages = [...next.messages, ...messages]
    has_more = next.has_more
  }
  return { messages, has_more }
}

export function createJumpActions(set: Set, get: Get): JumpActions {
  const gone = (error: unknown): void => {
    const missing = error instanceof ApiError && error.status === 404
    get().showToast(missing ? 'This message no longer exists' : 'Could not load that message', {
      tone: 'error',
    })
  }

  /** The chat was opened without reading it, and there is nothing old to show instead. */
  function release(key: string): void {
    if (get().unreadHeld !== key || get().past?.key === key || get().activeKey !== key) return
    set({ unreadHeld: null })
    get().markConversationRead(key)
  }

  /** The message is among the newest ones now: show it there. */
  function arrive(key: string, messageId: string): void {
    const s = get()
    if (s.past) set({ past: null, jumps: s.jumps + 1, openedUnread: unreadOf(s, key) })
    release(key)
    set({ highlightId: messageId })
  }

  /** Whether a loaded message is part of what the timeline of the conversation shows. */
  function loaded(key: string, chatId: string, messageId: string): boolean {
    const meta = get().timelines[key]
    const found = get().messages[chatId]?.find((m) => m.id === messageId)
    return meta?.status === 'ready' && !!found && found.timestamp >= (meta.from ?? 0)
  }

  async function seek(key: string, chatIds: string[], messageId: string): Promise<void> {
    const ticket = latest
    const stale = (): boolean => ticket !== latest || get().activeKey !== key
    const client = getClient()
    let target = await client.message(messageId)
    // An answer in a thread is not in the timeline; the message it answers is.
    if (target.thread_root && target.thread_root !== target.id)
      target = await client.message(target.thread_root).catch(() => target)
    if (stale()) return
    const shownId = target.thread_root === target.id || !target.thread_root ? target.id : messageId
    const meta = get().timelines[key]
    const from = meta?.status === 'ready' ? meta.from : undefined
    if (from !== undefined && target.timestamp >= from) {
      set((s) => joined(s, key, chatIds, [target], meta?.hasMore ?? true))
      return arrive(key, shownId)
    }
    const older = await client.messages({ chatIds, before: from, limit: NEAR })
    if (stale()) return
    const reaches = (older.messages[0]?.timestamp ?? Infinity) <= target.timestamp
    if (reaches || !older.has_more) {
      set((s) => joined(s, key, chatIds, older.messages, older.has_more))
      return arrive(key, shownId)
    }
    const around = await client.messages({ chatIds, around: target.timestamp, limit: WINDOW })
    if (stale()) return
    // A core from before this, on another computer, answers with the newest page.
    if (around.has_newer === undefined) {
      const all = await pageBack(chatIds, older, target.timestamp, stale)
      if (stale()) return
      if ((all.messages[0]?.timestamp ?? Infinity) > target.timestamp) throw new Error('too far')
      set((s) => joined(s, key, chatIds, all.messages, all.has_more))
      return arrive(key, shownId)
    }
    if (!around.has_newer) {
      set((s) => joined(s, key, chatIds, around.messages, around.has_more))
      return arrive(key, shownId)
    }
    const first = around.messages[0]?.timestamp ?? target.timestamp
    const last = around.messages.at(-1)?.timestamp ?? target.timestamp
    set((s) => ({
      past: {
        key,
        chatIds,
        messages: around.messages,
        from: first,
        to: last,
        hasMore: around.has_more,
        loadingOlder: false,
        loadingNewer: false,
      },
      jumps: s.jumps + 1,
      highlightId: shownId,
    }))
  }

  return {
    async openMessage(message) {
      cancelJump()
      const ticket = latest
      try {
        // A reminder can point into a chat that is not in the list, or that is gone.
        if (!get().chats[message.chat_id])
          get().adoptChats([await getClient().chat(message.chat_id)])
        if (ticket !== latest) return
        if (get().chats[message.chat_id]?.kind === 'status') {
          get().openChat(message.chat_id)
          return
        }
        get().openChat(message.chat_id, true)
        const key = get().activeKey
        const conversation = key ? conversationByKey(get(), key, Date.now()) : null
        if (!key || !conversation?.chatIds.includes(message.chat_id)) return
        if (loaded(key, message.chat_id, message.id)) return arrive(key, message.id)
        if (get().past?.messages.some((m) => m.id === message.id)) {
          set({ highlightId: message.id })
          return
        }
        under = ticket
        try {
          await seek(key, conversation.chatIds, message.id)
        } catch (error) {
          if (ticket !== latest || get().activeKey !== key) return
          gone(error)
          release(key)
        } finally {
          if (under === ticket) under = 0
        }
      } catch (error) {
        if (ticket === latest) gone(error)
      }
    },

    async loadPast(newer) {
      const past = get().past
      const busy = newer ? 'loadingNewer' : 'loadingOlder'
      if (!past || past[busy] || (!newer && !past.hasMore)) return
      const { jumps } = get()
      const update = (change: (now: PastWindow) => Partial<PastWindow>): void =>
        set((s) => (s.past && s.jumps === jumps ? { past: { ...s.past, ...change(s.past) } } : s))
      update(() => ({ [busy]: true }))
      try {
        const page = await getClient().messages({
          chatIds: past.chatIds,
          ...(newer ? { after: past.to } : { before: past.from }),
          limit: PAGE,
        })
        const now = get().past
        if (!now || get().jumps !== jumps) return
        if (!newer) {
          update((w) => ({
            messages: withPage(w, page.messages),
            from: page.messages[0]?.timestamp ?? w.from,
            hasMore: page.has_more,
            loadingOlder: false,
          }))
        } else if (page.has_newer) {
          update((w) => ({
            messages: withPage(w, page.messages),
            to: page.messages.at(-1)?.timestamp ?? w.to,
            loadingNewer: false,
          }))
        } else {
          // No gap is left. The place on the screen stays; what is below it is still unread.
          set((s) => ({
            ...joined(s, now.key, now.chatIds, withPage(now, page.messages), now.hasMore),
            past: null,
            openedUnread: unreadOf(s, now.key),
          }))
        }
      } catch {
        update(() => ({ [busy]: false }))
      }
    },

    toLatest() {
      cancelJump()
      const s = get()
      const key = s.past?.key ?? s.unreadHeld
      if (!key) return
      set({
        past: null,
        unreadHeld: null,
        highlightId: null,
        ...(s.past && { jumps: s.jumps + 1, openedUnread: unreadOf(s, key) }),
      })
      if (s.activeKey !== key) return
      if (s.timelines[key]?.status !== 'ready') void s.loadTimeline(key)
      s.markConversationRead(key)
    },

    sawLatest() {
      // While a jump is looked up, the newest messages are only passing by.
      const { unreadHeld, past } = get()
      if (unreadHeld && !past && under === 0) release(unreadHeld)
    },
  }
}
