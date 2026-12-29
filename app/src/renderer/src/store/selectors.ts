import type { MailMessage } from '@/api/mail'
import type { Message } from '@/api/types'
import { chatList, isStatusChat } from '@/lib/chatList'
import {
  buildCached,
  conversationKey,
  conversationList,
  filterConversations,
  type Conversation,
  type InboxFilter,
  type SentLast,
} from '@/lib/merge'
import { ALL_INBOXES, viewKey, webMailOf, type MailView } from '@/lib/mail'
import { mailOfRow, mixRows } from '@/lib/mixed'
import { withPhotos } from '@/lib/personPhoto'
import { keepSame } from '@/lib/same'
import { byTime } from './reducers'
import type { AppState } from './types'

type Sources = Pick<AppState, 'chats' | 'contacts'> & {
  /** For the network whose photo to show. */
  prefs?: Pick<AppState['prefs'], 'personPhotos'>
}
let built: (Pick<Sources, 'chats' | 'contacts'> & ReturnType<typeof conversationList>) | undefined

/** The inbox, rail, palette and keyboard navigation all use the same order. */
export function allConversations(state: Sources, now: number): Conversation[] {
  const { chats } = state
  const contacts = withPhotos(state.contacts, state.prefs?.personPhotos)
  if (
    built?.chats === chats &&
    built.contacts === contacts &&
    now >= built.from &&
    now < built.until
  )
    return built.list
  const { list, from, until } = conversationList(chatList(chats).groups, contacts, now)
  built = { chats, contacts, from, until, list: keepSame(built?.list, list) }
  return built.list
}

/** The same object as in the inbox list, and the same one again until something in it changes. */
export function conversationByKey(state: Sources, key: string, now: number): Conversation | null {
  const { groups, byKey } = chatList(state.chats)
  const contacts = withPhotos(state.contacts, state.prefs?.personPhotos)
  const at = byKey.get(key)
  if (at !== undefined) return buildCached(groups[at]!, contacts, now).conversation
  // A single account of a merged conversation can also be opened on its own.
  const single = key.startsWith('chat:') ? state.chats[key.slice(5)] : undefined
  return single && !isStatusChat(single) ? buildCached([single], contacts, now).conversation : null
}

/** Selection in inbox order. Chats that left this view do not take part. */
export function selectedConversations(
  visible: readonly Conversation[],
  selected: readonly string[],
): Conversation[] {
  const keys = new Set(selected)
  return visible.filter((c) => keys.has(c.key))
}

/** What the user wrote after the last message that the chat list knows, see `waitsForAnswer`. */
export function sentLast(state: Pick<AppState, 'chats' | 'messages'>): SentLast {
  const out: Record<string, number> = {}
  for (const id in state.messages) {
    // An answer in a thread is not part of the timeline.
    const last = state.messages[id]?.findLast((m) => !m.thread_root && !m.deleted)
    if (!last?.sender.is_me || last.status === 'failed') continue
    if (last.timestamp > (state.chats[id]?.last_message?.timestamp ?? 0)) out[id] = last.timestamp
  }
  return out
}

export function inboxFilter(
  state: Pick<
    AppState,
    | 'tab'
    | 'networkFilter'
    | 'accountFilter'
    | 'labelFilter'
    | 'communityFilter'
    | 'labels'
    | 'drafts'
  > & { prefs: Pick<AppState['prefs'], 'hiddenAccounts' | 'channelsInInbox'> },
  now: number,
  sent?: SentLast,
): InboxFilter {
  return {
    tab: state.tab,
    network: state.networkFilter,
    account: state.accountFilter,
    label: state.labelFilter,
    community: state.communityFilter,
    hidden: state.prefs.hiddenAccounts,
    channelsInInbox: state.prefs.channelsInInbox,
    labels: state.labels,
    drafts: state.drafts,
    sent,
    now,
  }
}

export function visibleConversations(state: AppState, now: number): Conversation[] {
  const sent = state.tab === 'unanswered' ? sentLast(state) : undefined
  return filterConversations(allConversations(state, now), inboxFilter(state, now, sent))
}

type MixState = Pick<
  AppState,
  'tab' | 'networkFilter' | 'labelFilter' | 'communityFilter' | 'soloKey' | 'mail' | 'prefs'
>

/** The mail that belongs between the chats of the list that is open, or null for none. */
export function mixedView(state: MixState): MailView | null {
  if (!state.prefs.mailInInbox || state.soloKey || state.mail.boxes.length === 0) return null
  if (state.networkFilter || state.labelFilter || state.communityFilter) return null
  if (state.tab !== 'all' && state.tab !== 'unread') return null
  return { ...ALL_INBOXES, filter: state.tab, search: '' }
}

const NO_MAIL: readonly MailMessage[] = []

/** What was read of that mail, newest first. */
export function mixedMail(state: MixState): readonly MailMessage[] {
  const view = mixedView(state)
  const list = view && state.mail.lists[viewKey(view)]
  return list ? list.ids.flatMap((id) => state.mail.messages[id] ?? []) : NO_MAIL
}

/** Whether this computer has more of that mail than was read. */
export function mixedMore(state: MixState): boolean {
  const view = mixedView(state)
  return !!view && !!state.mail.lists[viewKey(view)]?.more
}

/** The rows of the inbox from top to bottom: chats, with mail between them when that is on. */
export function inboxKeys(state: AppState, now: number): string[] {
  const chats = visibleConversations(state, now)
  const mail = mixedMail(state)
  if (mail.length === 0) return chats.map((c) => c.key)
  return mixRows(chats, mail, mixedMore(state)).map((r) => r.key)
}

/** Whether a mail opens here. Gmail in its own page has to be read there. */
export function readsHere(state: Pick<AppState, 'mail'>, id: string): boolean {
  const web = webMailOf(id)
  if (!web) return true
  const box = state.mail.boxes.find((b) => b.id === web.mailbox)
  return !!box && box.provider !== 'gmail-web'
}

/** A mail, or the answer to it, is open beside the chats. */
export const mailBeside = (state: Pick<AppState, 'view' | 'activeKey' | 'mail'>): boolean =>
  state.view === 'inbox' &&
  !state.activeKey &&
  state.mail.beside &&
  !!(state.mail.openId ?? state.mail.composing)

/** The mail in the inbox that a key is about: the marked row, or else the open one. */
export function inboxMail(state: AppState): string | null {
  if (state.view !== 'inbox') return null
  const open = mailBeside(state) ? state.mail.openId : null
  if (!state.cursorKey) return open
  const marked = mailOfRow(state.cursorKey)
  return marked && (marked === open || mixedView(state)) ? marked : null
}

export function conversationKeyOfChat(state: AppState, chatId: string): string | null {
  const chat = state.chats[chatId]
  if (!chat) return null
  return conversationKey(chat)
}

/** Messages of several chats merged into one oldest-first timeline. */
export function mergeTimeline(lists: Array<Message[] | undefined>): Message[] {
  const merged = lists.flatMap((list) => list ?? [])
  return merged.length > 1 ? merged.sort(byTime) : merged
}
