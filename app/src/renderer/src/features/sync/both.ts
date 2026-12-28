import { getClient } from '@/api/session'
import { startAgain } from '@/lib/page'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { useSyncStatus } from './syncState'

/** Where a browser keeps the choice. The app keeps it with the choice of whose chats it shows. */
const KEY = 'atrium.web.both'

export const webShowsBoth = (): boolean => localStorage.getItem(KEY) === '1'

interface BothChoice {
  /** The chats come from somewhere else, so there is something to put beside them. */
  can: boolean
  on: boolean
  /** The page loads again when it worked. */
  set: (on: boolean) => Promise<void>
}

/** Whether the chats of the computer show beside those of the Cloud, in one list (api/both.ts). */
export function useBoth(): BothChoice {
  const follow = useSyncStatus()?.follow
  const hosted = useStore((s) => s.health?.always_on ?? false)
  const sample = useStore((s) => s.sample)
  if (isWebVersion)
    return {
      can: hosted,
      on: hosted && webShowsBoth(),
      set: async (on) => {
        if (on) localStorage.setItem(KEY, '1')
        else localStorage.removeItem(KEY)
        useStore.getState().flushHeld()
        startAgain()
      },
    }
  return {
    can: !!follow && !sample,
    on: !!follow?.here && !sample,
    set: async (on) => {
      if (!follow) return
      useStore.getState().flushHeld() // a message that waits for Undo belongs to the chats of now
      await getClient().syncSetSource(follow.id, on)
    },
  }
}

/** For a menu: a failure shows below the chats. */
export function toggleBoth({ on, set }: BothChoice): void {
  set(!on).catch(() =>
    useStore.getState().showToast('It cannot be reached right now.', { tone: 'error' }),
  )
}

/** What the switch is called, in the menus and in the settings. */
export const BOTH_LABEL = isWebVersion
  ? 'Also show the chats of your computer'
  : 'Also show the chats of this computer'
