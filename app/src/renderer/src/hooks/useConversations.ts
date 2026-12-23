import { useMemo } from 'react'
import {
  buildConversations,
  filterConversations,
  type Conversation,
  type InboxTab,
} from '@/lib/merge'
import { keepSame } from '@/lib/same'
import { useStore } from '@/store'
import { conversationByKey, inboxFilter } from '@/store/selectors'
import { useNow } from './useNow'

// Rail, Inbox, palette and the open conversation all ask for the same list; with thousands of
// chats every hook instance building its own copy costs tens of milliseconds per change.
type State = ReturnType<typeof useStore.getState>
let built: { chats: unknown; contacts: unknown; now: number; list: Conversation[] } | undefined

function sharedConversations(
  chats: State['chats'],
  contacts: State['contacts'],
  now: number,
): Conversation[] {
  if (built?.chats === chats && built.contacts === contacts && built.now === now) return built.list
  // Usually only the time went on, and then every conversation is still the same.
  const list = keepSame(built?.list, buildConversations(Object.values(chats), contacts, now))
  built = { chats, contacts, now, list }
  return list
}

export function useAllConversations(): Conversation[] {
  const chats = useStore((s) => s.chats)
  const contacts = useStore((s) => s.contacts)
  const now = useNow()
  return useMemo(() => sharedConversations(chats, contacts, now), [chats, contacts, now])
}

const NO_DRAFTS = {}
/** What each list showed last, see keepSame. */
const shown = new Map<InboxTab, Conversation[]>()

/** `only` looks at another list than the one that is open, with the same network and label. */
export function useVisibleConversations(all: Conversation[], only?: InboxTab): Conversation[] {
  const open = useStore((s) => s.tab)
  const tab = only ?? open
  const networkFilter = useStore((s) => s.networkFilter)
  const accountFilter = useStore((s) => s.accountFilter)
  const labelFilter = useStore((s) => s.labelFilter)
  const labels = useStore((s) => s.labels)
  const hiddenAccounts = useStore((s) => s.prefs.hiddenAccounts)
  const channelsInInbox = useStore((s) => s.prefs.channelsInInbox)
  // Only the drafts tab filters on them; a letter typed in the composer changes nothing here.
  const drafts = useStore((s) => (s.tab === 'drafts' ? s.drafts : NO_DRAFTS))
  const now = useNow()
  return useMemo(() => {
    const list = keepSame(
      shown.get(tab),
      filterConversations(
        all,
        inboxFilter(
          {
            tab,
            networkFilter,
            accountFilter,
            labelFilter,
            labels,
            drafts,
            prefs: { hiddenAccounts, channelsInInbox },
          },
          now,
        ),
      ),
    )
    shown.set(tab, list)
    return list
  }, [
    all,
    tab,
    networkFilter,
    accountFilter,
    labelFilter,
    labels,
    drafts,
    hiddenAccounts,
    channelsInInbox,
    now,
  ])
}

export function useActiveConversation(): Conversation | null {
  // Picked inside the selector, so a message in another chat does not render the open one.
  const now = useNow()
  return useStore((s) => (s.activeKey ? conversationByKey(s, s.activeKey, now) : null))
}
