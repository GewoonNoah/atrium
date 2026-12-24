import { getClient } from '@/api/session'
import { findPlace } from '@/lib/moved'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { useSyncStatus } from './syncState'

/**
 * The chats on the screen come from another computer, where networks can only be connected and
 * removed at that computer itself. An always-on Atrium does allow it from here.
 */
export function useOtherComputer(): boolean {
  const follow = useSyncStatus()?.follow
  const health = useStore((s) => s.health)
  if (health?.always_on) return false
  return isWebVersion || (!!follow && !!health)
}

async function goTo(name: string): Promise<boolean> {
  if (isWebVersion) return (await import('@/web/moved')).goTo(name)
  const place = findPlace(await getClient().syncSources(), name)
  if (!place) return false
  useStore.getState().flushHeld() // a message that waits for Undo belongs to the chats of now
  await getClient().syncSetSource(place.id)
  return true
}

/** For accounts that moved: shows the chats of the Atrium where they work now. */
export async function showPlace(name: string): Promise<void> {
  if (await goTo(name).catch(() => false)) return
  const { showToast, openSettings } = useStore.getState()
  showToast('It cannot be reached right now.', {
    tone: 'error',
    action: { label: 'Settings', run: () => openSettings('accounts') },
  })
}
