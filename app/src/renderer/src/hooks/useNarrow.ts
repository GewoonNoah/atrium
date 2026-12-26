import { useSyncExternalStore } from 'react'
import { PHONE_QUERY } from '@/lib/screen'

/** Below this width the details and side panels become sheets over the conversation. */
export const NARROW_QUERY = '(max-width: 1180px)'

function mediaHook(media: string): () => boolean {
  // One for all parts: React reads it at every render, and making one is slow.
  let query: MediaQueryList | undefined
  const get = (): MediaQueryList => (query ??= window.matchMedia(media))
  const subscribe = (notify: () => void): (() => void) => {
    get().addEventListener('change', notify)
    return () => get().removeEventListener('change', notify)
  }
  const read = (): boolean => get().matches
  return () => useSyncExternalStore(subscribe, read, () => false)
}

/** True while the window is too narrow to put a panel next to the conversation. */
export const useNarrow = mediaHook(NARROW_QUERY)

/** True while there is room for one thing at a time, as on a phone. */
export const usePhone = mediaHook(PHONE_QUERY)

/** Below this width the folders move from the mail sidebar to a picker above the list. */
export const useCompactMail = mediaHook('(max-width: 860px)')
