import { useEffect } from 'react'
import { clearNotification, clearRead } from '@/lib/notify'
import { leads } from '@/lib/page'
import { dropPile } from '@/lib/piles'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'

/** After this long without a change the list of chats is as it is on the computer. */
const QUIET_MS = 1500

/** Takes the notification of a chat away once that chat is read, here or on another screen. */
export function useReadNotifications(): void {
  useEffect(
    () =>
      useStore.subscribe((now, before) => {
        if (now.chats === before.chats || !leads(now)) return
        for (const id in now.chats) {
          const chat = now.chats[id]
          const was = before.chats[id]
          if (chat === was || !chat || !was || chat.unread_count > 0 || was.unread_count === 0)
            continue
          dropPile(id)
          clearNotification(id)
        }
      }),
    [],
  )
  useEffect(() => {
    if (!isWebVersion) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = (): void => {
      const s = useStore.getState()
      // The list of last time, or one that is behind, does not know what is new.
      if (!s.loaded || s.copied || !s.streamOpen || !leads(s)) return
      clearRead((id) => useStore.getState().chats[id]?.unread_count === 0).catch(() => undefined)
    }
    const stop = useStore.subscribe((now, before) => {
      if (now.chats === before.chats && now.streamOpen === before.streamOpen) return
      clearTimeout(timer)
      timer = setTimeout(look, QUIET_MS)
    })
    return () => {
      stop()
      clearTimeout(timer)
    }
  }, [])
}
