import { getClient } from '@/api/session'
import { isStatusChat, newerSeen, STATUS_TTL_MS } from '@/lib/status'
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
      const chats = Object.values(get().chats).filter(isStatusChat)
      await Promise.all(chats.map((chat) => read(chat.id)))
    },

    adoptStatusSeen(seen) {
      const newer = newerSeen(get().statusSeen, seen)
      if (Object.keys(newer).length === 0) return
      set((s) => ({ statusSeen: { ...s.statusSeen, ...newer } }))
      keep(get().statusSeen)
    },

    seeStatuses(seen) {
      const { statusSeen, chats } = get()
      const newer = newerSeen(statusSeen, seen)
      if (Object.keys(newer).length === 0) return
      get().adoptStatusSeen(newer)
      getClient()
        .seeStatuses(newer)
        .catch(() => undefined) // goes along the next time the updates are read
      // Whether people hear that you looked is up to the core, for each update; not for the whole chat.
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
