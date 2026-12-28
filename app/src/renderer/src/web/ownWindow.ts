import { placeQuery, type Place } from '@/lib/page'
import { useStore } from '@/store'

/**
 * A chat or another page in a window of its own, as in the desktop app. It is this page again with
 * `?chat=` or `?beside=`, with a connection of its own. The browser gives it the session of the tab
 * that opened it.
 */

const CHANNEL = 'atrium-own-window'
const open = new Map<string, Window>()

const channel = (): BroadcastChannel | null =>
  typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null

/** One window per conversation; asking again brings it forward. Has to follow a click or key. */
export function openChatWindow(key: string): void {
  const there = open.get(key)
  if (there && !there.closed) return there.focus()
  const url = `/?chat=${encodeURIComponent(key)}`
  const own = window.open(url, `atrium-${key}`, 'popup,width=520,height=720')
  if (own) return void open.set(key, own)
  blocked()
}

/** A new window with any page of Atrium. Has to follow a click or key as well. */
export function openPageWindow(place: Place): void {
  const url = `/?${placeQuery(crypto.randomUUID(), place)}`
  if (!window.open(url, '_blank', 'popup,width=1200,height=800')) blocked()
}

function blocked(): void {
  useStore
    .getState()
    .showToast('Your browser blocked the window. Allow pop-ups for Atrium and try again.', {
      tone: 'error',
    })
}

/** Signing out ends these windows too: each of them has the session. */
export function closeChatWindows(): void {
  const to = channel()
  to?.postMessage('close')
  to?.close()
}

/** In such a window. */
export function followMainWindow(): () => void {
  const from = channel()
  if (from) from.onmessage = () => window.close()
  return () => from?.close()
}
