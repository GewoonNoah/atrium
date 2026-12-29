import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { filterConversations, type Conversation, type InboxTab, type SentLast } from '@/lib/merge'
import { keepSame } from '@/lib/same'
import { useStore } from '@/store'
import { allConversations, conversationByKey, inboxFilter, sentLast } from '@/store/selectors'
import { useNow } from './useNow'

export function useAllConversations(): Conversation[] {
  const chats = useStore((s) => s.chats)
  const contacts = useStore((s) => s.contacts)
  const personPhotos = useStore((s) => s.prefs.personPhotos)
  const now = useNow()
  return useMemo(
    () => allConversations({ chats, contacts, prefs: { personPhotos } }, now),
    [chats, contacts, personPhotos, now],
  )
}

const NO_DRAFTS = {}
const NOTHING_SENT: SentLast = {}
/** What each list showed last, see keepSame. */
const shown = new Map<InboxTab, Conversation[]>()

/** `only` looks at another list than the one that is open, with the same network and label. */
export function useVisibleConversations(all: Conversation[], only?: InboxTab): Conversation[] {
  const open = useStore((s) => s.tab)
  const tab = only ?? open
  const networkFilter = useStore((s) => s.networkFilter)
  const accountFilter = useStore((s) => s.accountFilter)
  const labelFilter = useStore((s) => s.labelFilter)
  const communityFilter = useStore((s) => s.communityFilter)
  const labels = useStore((s) => s.labels)
  const hiddenAccounts = useStore((s) => s.prefs.hiddenAccounts)
  const channelsInInbox = useStore((s) => s.prefs.channelsInInbox)
  // Only the drafts tab filters on them; a letter typed in the composer changes nothing here.
  const drafts = useStore((s) => (s.tab === 'drafts' ? s.drafts : NO_DRAFTS))
  // Only the unanswered tab looks at what was just sent.
  const sent = useStore(useShallow((s) => (tab === 'unanswered' ? sentLast(s) : NOTHING_SENT)))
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
            communityFilter,
            labels,
            drafts,
            prefs: { hiddenAccounts, channelsInInbox },
          },
          now,
          sent,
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
    communityFilter,
    labels,
    drafts,
    hiddenAccounts,
    channelsInInbox,
    sent,
    now,
  ])
}

export function useActiveConversation(): Conversation | null {
  // Picked inside the selector, so a message in another chat does not render the open one.
  const now = useNow()
  return useStore((s) => (s.activeKey ? conversationByKey(s, s.activeKey, now) : null))
}
