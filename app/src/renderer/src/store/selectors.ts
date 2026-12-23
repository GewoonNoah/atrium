import type { Chat, Message } from '@/api/types'
import { apartChats, contactGroup } from '@/lib/accounts'
import {
  buildConversations,
  conversationKey,
  filterConversations,
  type Conversation,
  type InboxFilter,
} from '@/lib/merge'
import type { AppState } from './types'

export function allConversations(state: AppState, now: number): Conversation[] {
  return buildConversations(Object.values(state.chats), state.contacts, now, state.accounts)
}

let direct:
  | {
      chats: AppState['chats']
      accounts: AppState['accounts']
      apart: ReadonlySet<string>
      byContact: Map<string, Chat[]>
    }
  | undefined

/** Direct chats per contact group (see contactGroup), made once for each version of the chat list. */
function directChats({ chats, accounts }: Pick<AppState, 'chats' | 'accounts'>): {
  apart: ReadonlySet<string>
  byContact: Map<string, Chat[]>
} {
  if (direct?.chats === chats && direct.accounts === accounts) return direct
  const apart = apartChats(Object.values(chats), accounts)
  const byContact = new Map<string, Chat[]>()
  for (const id in chats) {
    const chat = chats[id] as Chat
    const group = contactGroup(chat, apart)
    if (!group) continue
    const list = byContact.get(group)
    if (list) list.push(chat)
    else byContact.set(group, [chat])
  }
  direct = { chats, accounts, apart, byContact }
  return direct
}

/** The same object as in the inbox list, and the same one again until something in it changes. */
export function conversationByKey(
  state: Pick<AppState, 'chats' | 'contacts' | 'accounts'>,
  key: string,
  now: number,
): Conversation | null {
  const { apart, byContact } = directChats(state)
  const single = state.chats[key.slice(5)]
  const members = key.startsWith('c:')
    ? (byContact.get(key.slice(2)) ?? [])
    : single
      ? [single]
      : []
  if (members.length === 0) return null
  return buildConversations(members, state.contacts, now, state.accounts, apart)[0] ?? null
}

export function inboxFilter(
  state: Pick<
    AppState,
    'tab' | 'networkFilter' | 'accountFilter' | 'labelFilter' | 'labels' | 'drafts'
  > & { prefs: Pick<AppState['prefs'], 'hiddenAccounts' | 'channelsInInbox'> },
  now: number,
): InboxFilter {
  return {
    tab: state.tab,
    network: state.networkFilter,
    account: state.accountFilter,
    label: state.labelFilter,
    hidden: state.prefs.hiddenAccounts,
    channelsInInbox: state.prefs.channelsInInbox,
    labels: state.labels,
    drafts: state.drafts,
    now,
  }
}

export function visibleConversations(state: AppState, now: number): Conversation[] {
  return filterConversations(allConversations(state, now), inboxFilter(state, now))
}

export function conversationKeyOfChat(state: AppState, chatId: string): string | null {
  const chat = state.chats[chatId]
  if (!chat) return null
  return conversationKey(chat, directChats(state).apart)
}

/** Messages of several chats merged into one oldest-first timeline. */
export function mergeTimeline(lists: Array<Message[] | undefined>): Message[] {
  const merged = lists.flatMap((list) => list ?? [])
  return merged.length > 1
    ? merged.sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id))
    : merged
}
