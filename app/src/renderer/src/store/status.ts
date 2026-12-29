import { getClient } from '@/api/session'
import type { Chat } from '@/api/types'
import { updateChats } from '@/lib/chatList'
import { newerSeen, statusChatIds, STATUS_TTL_MS } from '@/lib/status'
import { upsertMessages } from './reducers'
import type { Get, Set } from './slice'
import type { Actions } from './types'

const KEY = 'atrium.status-seen'
const PAGE = 200
const MAX_PAGES = 5

/** Until when the updates of each person were looked at, as this window last knew. */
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

function keep(seen: Record<string, number>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(seen))
  } catch {
    // The core knows it too.
  }
}

export function createStatusActions(
  set: Set,
  get: Get,
): Pick<
  Actions,
  'loadStatuses' | 'readStatuses' | 'seeStatuses' | 'adoptStatusSeen' | 'setStatusNetwork'
> {
  let loading: Promise<void> | undefined
  const refresh = async (): Promise<void> => {
    // Instagram only tells when it is asked. What is here already shows in the meantime, and
    // what it finds comes in one by one.
    await Promise.all([get().readStatuses(), getClient().refreshStatuses()])
    await get().readStatuses()
  }

  return {
    setStatusNetwork: (statusNetwork) => set({ statusNetwork }),

    loadStatuses() {
      if (loading) return loading
      set({ statusBusy: true })
      loading = refresh().finally(() => {
        loading = undefined
        set({ statusBusy: false })
      })
      return loading
    },

    async readStatuses() {
      // First, so that what was watched on the phone does not show as new for a moment.
      try {
        const known = await getClient().statusSeen()
        const { statusSeen } = get()
        get().adoptStatusSeen(known)
        const missing = newerSeen(known, statusSeen)
        if (Object.keys(missing).length > 0) await getClient().seeStatuses(missing)
      } catch {
        // An older core does not keep this; then it stays in this window.
      }
      const since = Date.now() - STATUS_TTL_MS
      const read = async (chatId: string): Promise<void> => {
        let before: number | undefined
        for (let page = 0; page < MAX_PAGES; page += 1) {
          const previous = get().messages[chatId]
          const result = await getClient().messages({ chatIds: [chatId], before, limit: PAGE })
          set((s) => {
            let updates = result.messages
            const current = s.messages[chatId]
            // A file can arrive over the stream while this page is on its way. Putting it
            // back in the queue would leave the viewer waiting for an event it already got.
            if (previous !== current) {
              const then = new Map(previous?.map((m) => [m.id, m]))
              const now = new Map(current?.map((m) => [m.id, m]))
              updates = updates.filter((m) => then.get(m.id) === now.get(m.id))
            }
            return { messages: upsertMessages(s.messages, updates) }
          })
          before = result.messages[0]?.timestamp
          if (!result.has_more || before === undefined || before < since) break
        }
      }
      await Promise.all(statusChatIds(get().chats).map(read))
    },

    adoptStatusSeen(seen) {
      const newer = newerSeen(get().statusSeen, seen)
      if (Object.keys(newer).length === 0) return
      set((s) => ({ statusSeen: { ...s.statusSeen, ...newer } }))
      keep(get().statusSeen)
    },

    seeStatuses(seen) {
      const { statusSeen } = get()
      const newer = newerSeen(statusSeen, seen)
      if (Object.keys(newer).length === 0) return
      get().adoptStatusSeen(newer)
      getClient()
        .seeStatuses(newer)
        .catch(() => undefined) // goes along the next time the updates are read
      // Whether people hear that you looked is up to the core, for each update; not for the whole chat.
      const { chats } = get()
      const unread = statusChatIds(chats).filter((id) => chats[id]!.unread_count > 0)
      if (unread.length === 0) return
      const changes: Record<string, Chat> = {}
      for (const id of unread) changes[id] = { ...chats[id]!, unread_count: 0 }
      set({ chats: updateChats(chats, changes) })
      for (const id of unread) {
        void getClient()
          .markRead(id, false)
          .catch(() => undefined)
      }
    },
  }
}
