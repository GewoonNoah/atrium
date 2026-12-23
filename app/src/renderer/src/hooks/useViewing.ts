import { useEffect } from 'react'
import { privacyOf } from '@/lib/prefs'
import { whileFocused } from '@/lib/viewing'
import { useStore } from '@/store'
import { useActiveConversation } from './useConversations'

/**
 * Tells the core which chat the user looks at. WhatsApp, Messenger and X only say who is typing
 * while a chat is open. It shows the user as online there, so not in a chat that is read privately.
 */
export function useViewing(): void {
  const active = useActiveConversation()
  const inbox = useStore((s) => s.view === 'inbox')
  const open = useStore((s) => {
    if (!active) return false
    const { receipts, typing } = privacyOf(s.prefs, active.key)
    return receipts && typing
  })
  const ids =
    inbox && open && active
      ? active.chats
          .filter((c) => c.capabilities.typing)
          .map((c) => c.id)
          .join(',')
      : ''

  useEffect(() => {
    if (!ids) return
    return whileFocused((viewing) => {
      for (const id of ids.split(',')) useStore.getState().setViewing(id, viewing)
    })
  }, [ids])
}
