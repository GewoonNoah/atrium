import { create } from 'zustand'
import { getClient } from '@/api/session'
import type { SyncApproval } from '@/api/types'
import { useStore } from '@/store'
import { refreshSyncStatus, syncStatus } from './syncState'

interface Approvals {
  /** Computers and browsers that ask to be let in to the account. */
  list: SyncApproval[]
  /** The request this computer takes, because the person wants to type its code here. */
  taken: string
  /** Requests the person closed; the settings still show them. */
  later: string[]
  look: () => Promise<void>
  take: (id: string) => Promise<void>
  close: (id: string) => void
  reopen: (id: string) => void
  drop: (id: string) => void
}

export const useApprovals = create<Approvals>()((set, get) => ({
  list: [],
  taken: '',
  later: [],
  look: async () => {
    // The stream tells about the account of this computer as well, and there is none while the cloud
    // whose chats this computer shows is locked or away.
    const told = useStore.getState().streamOpen ? syncStatus() : null
    const st = told ?? (await refreshSyncStatus())
    if (!st?.signed_in || st.state === 'needs_login') {
      if (get().list.length > 0) set({ list: [] })
      return
    }
    const list = await getClient().syncApprovals(get().taken)
    if (list.length > 0 || get().list.length > 0) set({ list })
  },
  take: async (id) => {
    set({ taken: id })
    await get().look()
  },
  close: (id) => set((s) => ({ later: [...s.later, id] })),
  reopen: (id) => set((s) => ({ later: s.later.filter((l) => l !== id) })),
  drop: (id) => set((s) => ({ list: s.list.filter((a) => a.id !== id) })),
}))
