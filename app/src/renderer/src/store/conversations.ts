import { getClient } from '@/api/session'
import type { Chat, ChatPatch } from '@/api/types'
import { updateChats } from '@/lib/chatList'
import { privacyOf } from '@/lib/prefs'
import { NONE_SHOWN } from '@/lib/shownDeleted'
import { formatWake } from '@/lib/time'
import { cancelJump, chatKey, chatsMark, createJumpActions } from './jump'
import { omit, upsertMessages } from './reducers'
import {
  allConversations,
  conversationByKey,
  conversationKeyOfChat,
  mergeTimeline,
  inboxKeys,
  readsHere,
  selectedConversations,
  visibleConversations,
} from './selectors'
import type { Conversation } from '@/lib/merge'
import { mailOfRow } from '@/lib/mixed'
import type { Get, Set } from './slice'
import type { Actions, TimelineMeta } from './types'

type ConversationActions = Pick<
  Actions,
  | 'openConversation'
  | 'closeConversation'
  | 'openChat'
  | 'clearHighlight'
  | 'adoptChats'
  | 'loadTimeline'
  | 'preloadTimeline'
  | 'loadOlder'
  | 'fetchHistory'
  | 'loadHistory'
  | 'markConversationRead'
  | 'settingsIn'
  | 'loadReceipts'
  | 'openReminder'
  | 'archive'
  | 'unarchive'
  | 'togglePin'
  | 'snooze'
  | 'unsnooze'
  | 'markUnread'
  | 'markDone'
  | 'toggleMute'
  | 'toggleLowPriority'
  | 'archiveRead'
  | 'readAll'
  | 'changeSelected'
  | 'changeChat'
  | 'removeChat'
  | 'patchChats'
>

const PAGE = 50

/** The timeline of one chat on its own, also when it is part of a merged conversation. */
export { chatKey }

function applyPatch(chat: Chat, patch: ChatPatch): Chat {
  return { ...chat, ...patch }
}

/** Questions that are on their way, so the timeline and a list of files share the same one. */
const asking = new Map<string, Promise<{ added: number; more: boolean }>>()

function askHistory(chatId: string): Promise<{ added: number; more: boolean }> {
  const now = asking.get(chatId)
  if (now) return now
  const ask = getClient()
    .loadHistory(chatId)
    .finally(() => asking.delete(chatId))
  asking.set(chatId, ask)
  return ask
}

export function createConversationActions(
  set: Set,
  get: Get,
): ConversationActions & ReturnType<typeof createJumpActions> {
  const targetKey = (key?: string): string | null => key ?? get().cursorKey ?? get().activeKey
  const target = (key?: string): Conversation | null => {
    const k = targetKey(key)
    return k ? conversationByKey(get(), k, Date.now()) : null
  }

  function timelineChats(key: string): string[] {
    if (!key.startsWith('chat:')) return conversationByKey(get(), key, Date.now())?.chatIds ?? []
    const id = key.slice(5)
    return get().chats[id] ? [id] : []
  }

  /** One change of the list for all of them, however many there are. */
  function markRead(conversations: Conversation[]): void {
    const unread = conversations.flatMap(({ key, chats }) =>
      chats.filter((c) => c.unread_count > 0 || c.mentions > 0).map((chat) => ({ key, chat })),
    )
    if (unread.length === 0) return
    set((s) => {
      const changes: Record<string, Chat> = {}
      for (const { chat } of unread) changes[chat.id] = { ...chat, unread_count: 0, mentions: 0 }
      return { chats: updateChats(s.chats, changes) }
    })
    for (const { key, chat } of unread) {
      if (get().settled) tellRead(chat.id, key)
      else readEarly.set(chat.id, key)
    }
  }

  /** Read before the settings were in, with the conversation of each chat. */
  const readEarly = new Map<string, string>()

  function tellRead(chatId: string, key: string): void {
    void getClient()
      .markRead(chatId, privacyOf(get().prefs, key).receipts)
      .catch(() => undefined)
  }

  /** After a conversation leaves the current list, open the neighbouring one. */
  function advanceFrom(key: string, before: string[]): void {
    const index = before.indexOf(key)
    const next = before[index + 1] ?? before[index - 1] ?? null
    const wasActive = get().activeKey === key
    set({ cursorKey: next })
    if (wasActive) {
      // Mail that opens in its own page leaves the inbox: only after a click.
      if (next && readsHere(get(), mailOfRow(next) ?? '')) get().openCursor()
      else set({ activeKey: null })
    }
  }

  return {
    ...createJumpActions(set, get),

    openConversation(key, how, jumping) {
      const previous = get().activeKey
      if (how !== 'history' && previous && previous !== key) {
        set((s) => ({ back: [...s.back, previous].slice(-50), ahead: [] }))
      }
      const reopened = get().activeKey === key
      const unread = conversationByKey(get(), key, Date.now())?.unread ?? 0
      const { mail, past, jumps } = get()
      // A jump within the chat keeps the old messages on the screen, to look for its own there.
      const keep = jumping && reopened
      if (!jumping) cancelJump()
      set({
        unreadHeld: jumping ? key : null,
        ...(past && !keep && { past: null, jumps: jumps + 1 }),
        // A chat takes the place of the mail that was open beside the list.
        ...(mail.beside && { mail: { ...mail, beside: false, openId: null } }),
        activeKey: key,
        openedUnread: reopened && unread === 0 ? get().openedUnread : unread,
        highlightId: null,
        cursorKey: key,
        selected: [],
        view: 'inbox',
        replyTo: null,
        selection: null,
        ...(!reopened && { shownDeleted: NONE_SHOWN }),
        editing: null,
        dialog: null,
        // Files follow you from chat to chat; a search stays while its own hit is opened.
        side:
          get().side?.type === 'files' || (get().side?.type === 'find' && previous === key)
            ? get().side
            : null,
      })
      void get().loadTimeline(key)
      if (!jumping) get().markConversationRead(key)
    },

    closeConversation() {
      const { activeKey, soloKey } = get()
      if (!activeKey || soloKey) return false
      cancelJump()
      // Its row is no longer marked. `back` still knows it, so the arrows go on from there.
      set((s) => ({
        activeKey: null,
        past: null,
        unreadHeld: null,
        cursorKey: null,
        back: [...s.back, activeKey].slice(-50),
        ahead: [],
        highlightId: null,
        replyTo: null,
        selection: null,
        shownDeleted: NONE_SHOWN,
        editing: null,
        side: null,
      }))
      return true
    },

    async openReminder(reminder) {
      if (reminder.message_id) {
        await get().openMessage({ id: reminder.message_id, chat_id: reminder.chat_id })
      } else {
        get().openChat(reminder.chat_id)
      }
    },

    loadReceipts(chatIds) {
      for (const id of chatIds) {
        void getClient()
          .receipts(id)
          .then((list) =>
            set((s) => {
              const now = { ...s.receipts[id] }
              // Somebody can have read further while the answer was on its way.
              for (const r of list)
                if (!((now[r.person_id]?.read_up_to ?? 0) > r.read_up_to)) now[r.person_id] = r
              return { receipts: { ...s.receipts, [id]: now } }
            }),
          )
          .catch(() => undefined)
      }
    },

    openChat(chatId, jumping) {
      if (get().chats[chatId]?.kind === 'status') {
        set({ view: 'status' })
        return
      }
      const key = conversationKeyOfChat(get(), chatId)
      if (!key) return
      const { networkFilter, accountFilter, communityFilter } = get()
      const chat = get().chats[chatId]
      if (communityFilter && chat?.in_community?.id !== communityFilter)
        set({ communityFilter: null })
      if (
        (networkFilter && chat?.network !== networkFilter) ||
        (accountFilter && chat?.account_id !== accountFilter)
      )
        set({ networkFilter: null, accountFilter: null })
      get().openConversation(key, undefined, jumping)
    },

    clearHighlight: () => set({ highlightId: null }),

    adoptChats(chats) {
      set((s) => {
        const missing = chats.filter((c) => !s.chats[c.id])
        if (missing.length === 0) return s
        return { chats: { ...Object.fromEntries(missing.map((c) => [c.id, c])), ...s.chats } }
      })
    },

    async loadTimeline(key) {
      const chatIds = timelineChats(key)
      if (chatIds.length === 0) return
      const chats = chatsMark(chatIds)
      const known = (): TimelineMeta | undefined => {
        const meta = get().timelines[key]
        return meta?.chats === chats ? meta : undefined
      }
      const existing = known()
      if (existing?.status === 'loading') return
      set((s) => ({
        timelines: {
          ...s.timelines,
          [key]:
            existing?.status === 'ready'
              ? existing
              : { status: 'loading', hasMore: false, loadingMore: false, chats },
        },
      }))
      try {
        const page = await getClient().messages({ chatIds, limit: PAGE })
        const now = known()
        // Another account or network joined the conversation meanwhile, and has its own load.
        if (!now) return
        set((s) => ({
          messages: upsertMessages(s.messages, page.messages),
          timelines: {
            ...s.timelines,
            [key]:
              now.status === 'ready'
                ? now
                : {
                    status: 'ready',
                    hasMore: page.has_more,
                    loadingMore: false,
                    from: page.messages[0]?.timestamp,
                    chats,
                  },
          },
        }))
      } catch {
        const now = known()
        // What was read before stays, with the place from where the older messages go on.
        if (!now || now.status === 'ready') return
        set((s) => ({
          timelines: {
            ...s.timelines,
            [key]: { status: 'error', hasMore: false, loadingMore: false, chats },
          },
        }))
      }
    },

    preloadTimeline(key) {
      if (!get().timelines[key]) void get().loadTimeline(key)
    },

    async loadOlder(key) {
      const meta = get().timelines[key]
      const chatIds = timelineChats(key)
      if (!meta || chatIds.length === 0 || !meta.hasMore || meta.loadingMore) return
      // Not simply the oldest message that is here: one of the chats can be loaded further back
      // than the others, and what lies between would be skipped.
      const before =
        meta.from ??
        mergeTimeline(chatIds.map((id) => get().messages[id])).find(
          (m) => !m.id.startsWith('pending:'),
        )?.timestamp
      const update = (patch: Partial<TimelineMeta>): void =>
        set((s) => {
          const now = s.timelines[key]
          if (!now || now.chats !== meta.chats) return s
          return { timelines: { ...s.timelines, [key]: { ...now, ...patch } } }
        })
      update({ loadingMore: true })
      try {
        const page = await getClient().messages({ chatIds, before, limit: PAGE })
        set((s) => ({ messages: upsertMessages(s.messages, page.messages) }))
        update({
          status: 'ready',
          hasMore: page.has_more,
          loadingMore: false,
          from: page.messages[0]?.timestamp ?? before,
        })
      } catch {
        update({ loadingMore: false })
      }
    },

    async fetchHistory(key) {
      const ids = timelineChats(key).filter((id) => !get().historyEnd[id])
      let added = 0
      let problem: unknown
      for (const id of ids) {
        try {
          const result = await askHistory(id)
          added += result.added
          if (!result.more) set((s) => ({ historyEnd: { ...s.historyEnd, [id]: true } }))
        } catch (error) {
          problem = error
        }
      }
      // Also when nothing was added: the import in the background may have been here first.
      set((s) => {
        const meta = s.timelines[key]
        return meta ? { timelines: { ...s.timelines, [key]: { ...meta, hasMore: true } } } : s
      })
      if (added === 0 && problem) throw problem
    },

    async loadHistory(key) {
      try {
        await get().fetchHistory(key)
      } finally {
        await get().loadOlder(key)
      }
    },

    markConversationRead(key) {
      const conversation = conversationByKey(get(), key, Date.now())
      if (conversation) markRead([conversation])
    },

    settingsIn() {
      set({ settled: true })
      // A chat can have joined another conversation meanwhile.
      for (const [id, key] of readEarly) tellRead(id, conversationKeyOfChat(get(), id) ?? key)
      readEarly.clear()
    },

    async patchChats(chatIds, patch) {
      const before = get().chats
      const mirror =
        (get().prefs.mirror && (patch.pinned !== undefined || patch.muted_until !== undefined)) ||
        // The archive is where the threads go that are settled in T3 Code.
        (patch.archived !== undefined && chatIds.some((id) => before[id]?.network === 't3code'))
      set((s) => {
        const changes: Record<string, Chat> = {}
        for (const id of chatIds) {
          const chat = s.chats[id]
          if (chat) changes[id] = applyPatch(chat, patch)
        }
        return { chats: updateChats(s.chats, changes) }
      })
      const failed: string[] = []
      if (chatIds.length > 1) {
        // One request for the lot (the core takes up to 5,000): archiving a thousand chats
        // used to be a thousand requests.
        for (let from = 0; from < chatIds.length; from += 5000) {
          const part = chatIds.slice(from, from + 5000)
          try {
            const { results } = await getClient().patchChats(part, patch, mirror)
            for (const r of results) if (!r.ok) failed.push(r.id)
          } catch {
            failed.push(...part)
          }
        }
      } else {
        for (const id of chatIds) {
          try {
            await getClient().patchChat(id, patch, mirror)
          } catch {
            failed.push(id)
          }
        }
      }
      if (failed.length === 0) return
      set((s) => {
        const changes: Record<string, Chat> = {}
        // Only what this changed: a message can have come in meanwhile.
        for (const id of failed) {
          const [chat, was] = [s.chats[id], before[id]]
          if (!chat || !was) continue
          const undo = Object.keys(patch).map((k) => [k, was[k as keyof Chat]])
          changes[id] = { ...chat, ...Object.fromEntries(undo) }
        }
        return { chats: updateChats(s.chats, changes) }
      })
      get().showToast(
        failed.length === chatIds.length
          ? 'That did not go through. Nothing was changed.'
          : `${failed.length} of ${chatIds.length} chats could not be changed.`,
        { tone: 'error' },
      )
    },

    archive(key) {
      const conversation = target(key)
      if (!conversation || conversation.archived) return
      const k = conversation.key
      const order = inboxKeys(get(), Date.now())
      if (get().prefs.readOnArchive) markRead([conversation])
      void get().patchChats(conversation.chatIds, { archived: true })
      advanceFrom(k, order)
      get().showToast(`Archived ${conversation.title}`, {
        undo: () => void get().patchChats(conversation.chatIds, { archived: false }),
      })
    },

    unarchive(key) {
      const conversation = target(key)
      if (conversation) void get().patchChats(conversation.chatIds, { archived: false })
    },

    togglePin(key) {
      const conversation = target(key)
      if (conversation)
        void get().patchChats(conversation.chatIds, { pinned: !conversation.pinned })
    },

    snooze(until, key) {
      const conversation = target(key)
      if (!conversation) return
      const k = conversation.key
      const order = inboxKeys(get(), Date.now())
      set({ dialog: null })
      void get().patchChats(conversation.chatIds, { snoozed_until: until })
      advanceFrom(k, order)
      get().showToast(`${conversation.title} comes back ${formatWake(until, Date.now())}`, {
        undo: () => void get().patchChats(conversation.chatIds, { snoozed_until: null }),
      })
    },

    unsnooze(key) {
      const conversation = target(key)
      if (conversation) void get().patchChats(conversation.chatIds, { snoozed_until: null })
    },

    markUnread(key) {
      const conversation = target(key)
      const chat = conversation?.chats[0]
      if (!conversation || !chat) return
      set((s) => ({
        chats: updateChats(s.chats, {
          [chat.id]: { ...chat, unread_count: Math.max(1, chat.unread_count) },
        }),
        activeKey: s.activeKey === conversation.key ? null : s.activeKey,
      }))
      void getClient()
        .markUnread(chat.id, get().prefs.mirror)
        .catch(() => undefined)
    },

    markDone(key) {
      const conversation = target(key)
      const last = conversation?.lastMessage
      if (!conversation || !last) return
      const { chatIds, title } = conversation
      markRead([conversation])
      // Up to this message, so that the next one asks for an answer again.
      void get().patchChats(chatIds, { done_at: last.timestamp })
      get().showToast(`${title} is done`, {
        undo: () => void get().patchChats(chatIds, { done_at: null }),
      })
    },

    toggleMute(key) {
      const conversation = target(key)
      if (!conversation) return
      void get().patchChats(conversation.chatIds, { muted_until: conversation.muted ? null : -1 })
    },

    toggleLowPriority(key) {
      const c = target(key)
      if (!c) return
      const low = !c.lowPriority
      void get().patchChats(c.chatIds, { low_priority: low })
      get().showToast(
        low ? `${c.title} moved to low priority` : `${c.title} is back in the inbox`,
        {
          undo: () => void get().patchChats(c.chatIds, { low_priority: !low }),
        },
      )
    },

    readAll(keys) {
      const state = get()
      const now = Date.now()
      markRead(
        keys
          ? allConversations(state, now).filter((c) => keys.has(c.key))
          : visibleConversations(state, now),
      )
    },

    archiveRead() {
      const read = visibleConversations(get(), Date.now()).filter(
        (c) => c.unread === 0 && !c.pinned && !get().drafts[c.key],
      )
      if (read.length === 0) {
        get().showToast('There is nothing to archive')
        return
      }
      const ids = read.flatMap((c) => c.chatIds)
      void get().patchChats(ids, { archived: true })
      get().showToast(`Archived ${read.length} ${read.length === 1 ? 'chat' : 'chats'}`, {
        undo: () => void get().patchChats(ids, { archived: false }),
      })
    },

    changeSelected(change) {
      const { selected, activeKey, patchChats, showToast } = get()
      const list = visibleConversations(get(), Date.now())
      const picked = selectedConversations(list, selected)
      set({ selected: [] })
      if (picked.length === 0) return
      if (change === 'read') {
        markRead(picked)
        return
      }
      const count = (n: number): string => `${n} ${n === 1 ? 'chat' : 'chats'}`
      if (change === 'mute') {
        const loud = picked.filter((c) => !c.muted)
        const on = loud.length > 0
        const ids = (on ? loud : picked).flatMap((c) => c.chatIds)
        void patchChats(ids, { muted_until: on ? -1 : null })
        showToast(on ? `Muted ${count(loud.length)}` : `Unmuted ${count(picked.length)}`, {
          undo: on ? () => void patchChats(ids, { muted_until: null }) : undefined,
        })
        return
      }
      const inside = picked.filter((c) => !c.archived)
      const archived = inside.length > 0
      const moved = archived ? inside : picked
      const ids = moved.flatMap((c) => c.chatIds)
      if (archived && get().prefs.readOnArchive) markRead(moved)
      void patchChats(ids, { archived })
      const gone = new Set(moved.map((c) => c.key))
      const at = list.findIndex((c) => gone.has(c.key))
      const next = [...list.slice(at), ...list.slice(0, at).reverse()].find((c) => !gone.has(c.key))
      set({
        cursorKey: next?.key ?? null,
        ...(activeKey && gone.has(activeKey) && { activeKey: null, side: null }),
      })
      showToast(
        archived ? `Archived ${count(moved.length)}` : `Moved ${count(moved.length)} to the inbox`,
        { undo: () => void patchChats(ids, { archived: !archived }) },
      )
    },

    async changeChat(run, done) {
      try {
        const chat = await run
        set((s) => ({ chats: updateChats(s.chats, { [chat.id]: chat }) }))
        if (done) get().showToast(done, { tone: 'done' })
        return true
      } catch (error) {
        get().showToast(error instanceof Error ? error.message : 'That did not work', {
          tone: 'error',
        })
        return false
      }
    },

    async removeChat(run, chatId, done) {
      // The news that it is gone can be faster than the answer, and then nobody knows its key.
      const key = conversationKeyOfChat(get(), chatId)
      try {
        await run
        set((s) => ({
          chats: omit(s.chats, chatId),
          activeKey: s.activeKey === key ? null : s.activeKey,
        }))
        get().showToast(done, { tone: 'done' })
      } catch (error) {
        get().showToast(error instanceof Error ? error.message : 'That did not work', {
          tone: 'error',
        })
      }
    },
  }
}
