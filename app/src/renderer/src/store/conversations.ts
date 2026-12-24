import { getClient } from '@/api/session'
import type { Chat, ChatPatch } from '@/api/types'
import { newTxnId } from '@/lib/id'
import { privacyOf } from '@/lib/prefs'
import { formatWake } from '@/lib/time'
import { omit, upsertMessages } from './reducers'
import {
  conversationByKey,
  conversationKeyOfChat,
  mergeTimeline,
  inboxKeys,
  visibleConversations,
} from './selectors'
import { webMailOf } from '@/lib/mail'
import type { Conversation } from '@/lib/merge'
import { mailOfRow } from '@/lib/mixed'
import type { Get, Set } from './slice'
import type { Actions, TimelineMeta } from './types'

type ConversationActions = Pick<
  Actions,
  | 'openConversation'
  | 'closeConversation'
  | 'openChat'
  | 'openMessage'
  | 'clearHighlight'
  | 'adoptChats'
  | 'loadTimeline'
  | 'preloadTimeline'
  | 'loadOlder'
  | 'loadHistory'
  | 'markConversationRead'
  | 'loadReceipts'
  | 'openReminder'
  | 'archive'
  | 'unarchive'
  | 'togglePin'
  | 'snooze'
  | 'unsnooze'
  | 'markUnread'
  | 'toggleMute'
  | 'toggleLowPriority'
  | 'archiveRead'
  | 'changeSelected'
  | 'setLabels'
  | 'changeChat'
  | 'removeChat'
  | 'saveReminder'
  | 'patchChats'
>

const PAGE = 50
/** Paging back to a search hit: big pages, with a ceiling so it always ends. */
const SEEK_PAGE = 200
const SEEK_PAGES = 50

/** The timeline of one chat on its own, also when it is part of a merged conversation. */
export const chatKey = (chatId: string): string => `chat:${chatId}`

const chatsMark = (chatIds: string[]): string => [...chatIds].sort().join(' ')

function applyPatch(chat: Chat, patch: ChatPatch): Chat {
  return { ...chat, ...patch }
}

export function createConversationActions(set: Set, get: Get): ConversationActions {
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
      const chats = { ...s.chats }
      for (const { chat } of unread) chats[chat.id] = { ...chat, unread_count: 0, mentions: 0 }
      return { chats }
    })
    for (const { key, chat } of unread)
      void getClient()
        .markRead(chat.id, privacyOf(get().prefs, key).receipts)
        .catch(() => undefined)
  }

  /** After a conversation leaves the current list, open the neighbouring one. */
  function advanceFrom(key: string, before: string[]): void {
    const index = before.indexOf(key)
    const next = before[index + 1] ?? before[index - 1] ?? null
    const wasActive = get().activeKey === key
    set({ cursorKey: next })
    if (wasActive) {
      // Mail of a web mailbox opens in another place: only after a click.
      if (next && !webMailOf(mailOfRow(next) ?? '')) get().openCursor()
      else set({ activeKey: null })
    }
  }

  return {
    openConversation(key, how) {
      const previous = get().activeKey
      if (how !== 'history' && previous && previous !== key) {
        set((s) => ({ back: [...s.back, previous].slice(-50), ahead: [] }))
      }
      const reopened = get().activeKey === key
      const unread = conversationByKey(get(), key, Date.now())?.unread ?? 0
      const { mail } = get()
      set({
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
        editing: null,
        dialog: null,
        // Files follow you from chat to chat; a search stays while its own hit is opened.
        side:
          get().side?.type === 'files' || (get().side?.type === 'find' && previous === key)
            ? get().side
            : null,
      })
      void get().loadTimeline(key)
      get().markConversationRead(key)
    },

    closeConversation() {
      const { activeKey, soloKey } = get()
      if (!activeKey || soloKey) return false
      // The cursor stays on its row, so the arrows go on from there and Back opens it again.
      set((s) => ({
        activeKey: null,
        cursorKey: activeKey,
        back: [...s.back, activeKey].slice(-50),
        ahead: [],
        highlightId: null,
        replyTo: null,
        selection: null,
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
            set((s) => ({
              receipts: {
                ...s.receipts,
                [id]: Object.fromEntries(list.map((r) => [r.person_id, r])),
              },
            })),
          )
          .catch(() => undefined)
      }
    },

    openChat(chatId) {
      if (get().chats[chatId]?.kind === 'status') {
        set({ view: 'status' })
        return
      }
      const key = conversationKeyOfChat(get(), chatId)
      if (!key) return
      const { networkFilter, accountFilter } = get()
      const chat = get().chats[chatId]
      if (
        (networkFilter && chat?.network !== networkFilter) ||
        (accountFilter && chat?.account_id !== accountFilter)
      )
        set({ networkFilter: null, accountFilter: null })
      get().openConversation(key)
    },

    async openMessage(message) {
      get().openChat(message.chat_id)
      if (get().chats[message.chat_id]?.kind === 'status') return
      const key = get().activeKey
      const conversation = key ? conversationByKey(get(), key, Date.now()) : null
      if (!key || !conversation) return
      const has = (): boolean =>
        get().messages[message.chat_id]?.some((m) => m.id === message.id) ?? false
      let before: number | undefined
      try {
        for (let page = 0; page < SEEK_PAGES && !has(); page += 1) {
          const result = await getClient().messages({
            chatIds: conversation.chatIds,
            before,
            limit: SEEK_PAGE,
          })
          if (get().activeKey !== key) return
          const from = result.messages[0]?.timestamp ?? before
          const lane = chatKey(message.chat_id)
          const reached = (meta?: TimelineMeta): Partial<TimelineMeta> =>
            from !== undefined && (meta?.from === undefined || from < meta.from)
              ? { hasMore: result.has_more, from }
              : {}
          set((s) => ({
            messages: upsertMessages(s.messages, result.messages),
            timelines: {
              ...s.timelines,
              [key]: {
                hasMore: result.has_more,
                ...s.timelines[key],
                ...reached(s.timelines[key]),
                status: 'ready',
                loadingMore: false,
                chats: chatsMark(conversation.chatIds),
              },
              // The same messages, when only this account is shown.
              ...(s.timelines[lane] && {
                [lane]: { ...s.timelines[lane], ...reached(s.timelines[lane]) },
              }),
            },
          }))
          before = from
          if (!result.has_more || before === undefined) break
        }
      } catch {
        get().showToast('Could not load that message', { tone: 'error' })
        return
      }
      if (has()) set({ highlightId: message.id })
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
        if (!known()) return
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

    async loadHistory(key) {
      const ids = timelineChats(key).filter((id) => !get().historyEnd[id])
      let added = 0
      let problem: unknown
      for (const id of ids) {
        try {
          const result = await getClient().loadHistory(id)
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
      await get().loadOlder(key)
      if (added === 0 && problem) throw problem
    },

    markConversationRead(key) {
      const conversation = conversationByKey(get(), key, Date.now())
      if (conversation) markRead([conversation])
    },

    async patchChats(chatIds, patch) {
      const before = get().chats
      const mirror =
        get().prefs.mirror && (patch.pinned !== undefined || patch.muted_until !== undefined)
      set((s) => {
        const chats = { ...s.chats }
        for (const id of chatIds) {
          const chat = chats[id]
          if (chat) chats[id] = applyPatch(chat, patch)
        }
        return { chats }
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
        const chats = { ...s.chats }
        for (const id of failed) if (before[id]) chats[id] = before[id]
        return { chats }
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
        chats: { ...s.chats, [chat.id]: { ...chat, unread_count: Math.max(1, chat.unread_count) } },
        activeKey: s.activeKey === conversation.key ? null : s.activeKey,
      }))
      void getClient()
        .markUnread(chat.id, get().prefs.mirror)
        .catch(() => undefined)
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
      const picked = list.filter((c) => selected.includes(c.key))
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

    async setLabels(key, labels) {
      const c = target(key)
      if (!c) return
      set((s) => ({
        chats: {
          ...s.chats,
          ...Object.fromEntries(c.chatIds.map((id) => [id, { ...(s.chats[id] as Chat), labels }])),
        },
      }))
      try {
        await Promise.all(c.chatIds.map((id) => getClient().setChatLabels(id, labels)))
      } catch {
        set((s) => ({
          chats: { ...s.chats, ...Object.fromEntries(c.chats.map((x) => [x.id, x])) },
        }))
        get().showToast('Could not change the labels', { tone: 'error' })
      }
    },

    async changeChat(run, done) {
      try {
        const chat = await run
        set((s) => ({ chats: { ...s.chats, [chat.id]: chat } }))
        if (done) get().showToast(done)
        return true
      } catch (error) {
        get().showToast(error instanceof Error ? error.message : 'That did not work', {
          tone: 'error',
        })
        return false
      }
    },

    async removeChat(run, chatId, done) {
      try {
        await run
        const key = conversationKeyOfChat(get(), chatId)
        set((s) => ({
          chats: omit(s.chats, chatId),
          activeKey: s.activeKey === key ? null : s.activeKey,
        }))
        get().showToast(done)
      } catch (error) {
        get().showToast(error instanceof Error ? error.message : 'That did not work', {
          tone: 'error',
        })
      }
    },

    async saveReminder(reminder) {
      try {
        const saved = await getClient().saveReminder(reminder.id ?? newTxnId(), reminder)
        set((s) => ({ dialog: null, reminders: { ...s.reminders, [saved.id]: saved } }))
        get().showToast(
          `Reminder set for ${formatWake(saved.at, Date.now()).replace(/^(at|on|om|op|um|am) /, '')}`,
        )
      } catch (error) {
        get().showToast(error instanceof Error ? error.message : 'Could not set the reminder', {
          tone: 'error',
        })
      }
    },
  }
}
