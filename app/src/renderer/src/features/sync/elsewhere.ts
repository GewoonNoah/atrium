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
