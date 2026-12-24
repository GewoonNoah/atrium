import { getClient } from '@/api/session'
import { isStatusChat, STATUS_TTL_MS } from '@/lib/status'
import { upsertMessages } from './reducers'
import type { Get, Set } from './slice'
import type { Actions } from './types'

const KEY = 'atrium.status-seen'
const PAGE = 200
const MAX_PAGES = 5

/** Until when the updates of each person were looked at. Stays on this computer. */
export function loadStatusSeen(): Record<string, number> {
  const out: Record<string, number> = {}
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>
    for (const [id, at] of Object.entries(stored)) {
      if (typeof at === 'number' && Date.now() - at < STATUS_TTL_MS) out[id] = at
    }
  } catch {
    // Damaged or unavailable: everything counts as new.
  }
  return out
}

export function createStatusActions(
  set: Set,
  get: Get,
): Pick<Actions, 'loadStatuses' | 'readStatuses' | 'seeStatus'> {
  return {
    async loadStatuses() {
      set({ statusBusy: true })
      try {
        // Instagram only tells when it is asked. What is here already shows in the meantime, and
        // what it finds comes in one by one.
        await Promise.all([get().readStatuses(), getClient().refreshStatuses()])
        await get().readStatuses()
      } finally {
        set({ statusBusy: false })
      }
    },

    async readStatuses() {
      const since = Date.now() - STATUS_TTL_MS
      const read = async (chatId: string): Promise<void> => {
        let before: number | undefined
        for (let page = 0; page < MAX_PAGES; page += 1) {
          const result = await getClient().messages({ chatIds: [chatId], before, limit: PAGE })
          set((s) => ({ messages: upsertMessages(s.messages, result.messages) }))
          before = result.messages[0]?.timestamp
          if (!result.has_more || before === undefined || before < since) break
        }
      }
      const chats = Object.values(get().chats).filter(isStatusChat)
      await Promise.all(chats.map((chat) => read(chat.id)))
    },

    seeStatus(senderId, at) {
      const { statusSeen, chats } = get()
      if ((statusSeen[senderId] ?? 0) >= at) return
      const next = { ...statusSeen, [senderId]: at }
      set({ statusSeen: next })
      try {
        localStorage.setItem(KEY, JSON.stringify(next))
      } catch {
        // Only means it shows as new again after a restart.
      }
      // Reading the chat on the network would tell everyone in it that you looked, so it does not.
      for (const chat of Object.values(chats)) {
        if (!isStatusChat(chat) || chat.unread_count === 0) continue
        set((s) => ({ chats: { ...s.chats, [chat.id]: { ...chat, unread_count: 0 } } }))
        void getClient()
          .markRead(chat.id, false)
          .catch(() => undefined)
      }
    },
  }
}
