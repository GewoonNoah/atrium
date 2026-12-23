import type { Chat, Message } from '@/api/types'
import {
  buildConversations,
  conversationKey,
  filterConversations,
  personOf,
  type Conversation,
  type InboxFilter,
} from '@/lib/merge'
import type { AppState } from './types'

export function allConversations(state: AppState, now: number): Conversation[] {
  return buildConversations(Object.values(state.chats), state.contacts, now)
}

let direct: { chats: AppState['chats']; byPerson: Map<string, Chat[]> } | undefined

/** Direct chats per person, made once for each version of the chat list. */
function directChats(chats: AppState['chats']): Map<string, Chat[]> {
  if (direct?.chats === chats) return direct.byPerson
  const byPerson = new Map<string, Chat[]>()
  for (const id in chats) {
    const chat = chats[id] as Chat
    const person = personOf(chat)
    if (!person) continue
    const list = byPerson.get(person)
    if (list) list.push(chat)
    else byPerson.set(person, [chat])
  }
  direct = { chats, byPerson }
  return byPerson
}

/** The same object as in the inbox list, and the same one again until something in it changes. */
export function conversationByKey(
  state: Pick<AppState, 'chats' | 'contacts'>,
  key: string,
  now: number,
): Conversation | null {
  const single = state.chats[key.slice(5)]
  const members = key.startsWith('c:')
    ? (directChats(state.chats).get(key.slice(2)) ?? [])
    : single
      ? [single]
      : []
  if (members.length === 0) return null
  return buildConversations(members, state.contacts, now)[0] ?? null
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
  return conversationKey(chat)
}

/** Messages of several chats merged into one oldest-first timeline. */
export function mergeTimeline(lists: Array<Message[] | undefined>): Message[] {
  const merged = lists.flatMap((list) => list ?? [])
  return merged.length > 1
    ? merged.sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id))
    : merged
}
