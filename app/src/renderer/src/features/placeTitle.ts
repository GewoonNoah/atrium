import { PHONE_PAGES } from '@/hooks/usePhoneTabs'
import { useActiveConversation } from '@/hooks/useConversations'
import type { PhoneTab } from '@/lib/phoneTabs'
import { useStore } from '@/store'

/** The name of a page, for a window or a part of a split screen. */
export function placeLabel(view: string): string {
  if (view === 'ask') return 'Ask your messages'
  if (view === 'add-account' || view === 'move-accounts') return 'Add account'
  const page: string = view === 'inbox' ? 'chats' : view
  return page in PHONE_PAGES ? PHONE_PAGES[page as PhoneTab].label : 'Atrium'
}

/** What this page shows: the open chat, or else the name of the page. */
export function usePlaceTitle(): string {
  const view = useStore((s) => s.view)
  const chat = useActiveConversation()
  return view === 'inbox' && chat ? chat.title : placeLabel(view)
}
