import { isLocked } from './appLock'
import { isPane } from './page'

const CHANNEL = 'atrium-front'
/** The other windows that somebody looks at now. */
const others = new Set<string>()

/**
 * Whether somebody looks at Atrium, in this window or another one. Then a notification says nothing
 * new, and its sound is in the way.
 */
export const atriumInUse = (): boolean => !isLocked() && (document.hasFocus() || others.size > 0)

/** Every window tells the main page whether it is in front. A pane has the window of its page. */
export function followFront(main: boolean): void {
  if (isPane || typeof BroadcastChannel !== 'function') return
  const channel = new BroadcastChannel(CHANNEL)
  if (main) {
    channel.onmessage = ({ data }: MessageEvent<{ id: string; front: boolean }>) => {
      if (data.front) others.add(data.id)
      else others.delete(data.id)
    }
    // With the keys here they are nowhere else, also when a window could not say goodbye.
    window.addEventListener('focus', () => others.clear())
    return
  }
  const id = crypto.randomUUID()
  const say = (front: boolean): void => channel.postMessage({ id, front })
  window.addEventListener('focus', () => say(true))
  // The keys may only have gone to a pane of this window.
  window.addEventListener('blur', () => setTimeout(() => say(document.hasFocus()), 50))
  window.addEventListener('pagehide', () => say(false))
  if (document.hasFocus()) say(true)
}
