import { getClient } from '@/api/session'
import type { Account } from '@/api/types'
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

/** The same for one account: those beside the others are at this computer, or for a browser at yours. */
export function useElsewhere(account: Account): boolean {
  const other = useOtherComputer()
  return account.aside ? isWebVersion : other
}

/** Says where an account is that is beside the others. */
export const asideText = (): string => (isWebVersion ? 'on your computer' : 'on this computer')

/** Such an account in a list. */
export const asideName = (name: string): string =>
  isWebVersion ? `${name} (on your computer)` : `${name} (on this computer)`

async function goTo(name: string): Promise<boolean> {
  if (isWebVersion) return (await import('@/web/moved')).goTo(name)
  const place = findPlace(await getClient().syncSources(), name)
  if (!place) return false
  useStore.getState().flushHeld() // a message that waits for Undo belongs to the chats of now
  await getClient().syncSetSource(place.id, true)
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
