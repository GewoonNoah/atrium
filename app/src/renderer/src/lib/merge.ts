import type {
  Chat,
  ChatKind,
  Contact,
  Label,
  MessagePreview,
  NetworkID,
  ReactionPreview,
} from '@/api/types'
import { isMuted, isSnoozed } from './chats'
import { isLabelQuiet } from './labels'
import type { Draft } from './prefs'
import { isStatusChat } from './status'

export interface Conversation {
  key: string
  contactId?: string
  title: string
  avatarUrl?: string
  kind: ChatKind
  /** Member chats, most recent activity first. */
  chats: Chat[]
  chatIds: string[]
  /** Distinct networks, most recently active first. */
  networks: NetworkID[]
  /** Distinct accounts, most recently active first. */
  accountIds: string[]
  unread: number
  mentions: number
  lastMessage?: MessagePreview
  /** Only when it came after the last message. */
  lastReaction?: ReactionPreview
  lastActivityAt: number
  archived: boolean
  pinned: boolean
  muted: boolean
  lowPriority: boolean
  /** A stranger who waits for an answer. */
  request: boolean
  blocked: boolean
  labels: string[]
  /** Earliest wake-up time when every live chat is snoozed, otherwise null. */
  snoozedUntil: number | null
}

export type InboxTab =
  | 'all'
  | 'unread'
  | 'later'
  | 'people'
  | 'groups'
  | 'channels'
  | 'drafts'
  | 'unanswered'
  | 'low'
  | 'requests'
  | 'archived'

export interface InboxFilter {
  tab: InboxTab
  network: NetworkID | null
  /** One account of a network that has several. */
  account?: string | null
  label: string | null
  /** Accounts that only show in their own inbox. */
  hidden?: readonly string[]
  /** Channels are in the inbox with everything else, instead of only in their own list. */
  channelsInInbox?: boolean
  labels: Record<string, Label>
  drafts: Record<string, Draft>
  now: number
}

/** The person whose conversation a direct chat is part of; undefined for one that stands alone. */
export function personOf(chat: Chat): string | undefined {
  return chat.kind === 'dm' ? chat.contact_id || undefined : undefined
}

export function conversationKey(chat: Chat): string {
  const person = personOf(chat)
  return person ? `c:${person}` : `chat:${chat.id}`
}

function build(
  key: string,
  chats: Chat[],
  contact: Contact | undefined,
  now: number,
): Conversation {
  const sorted = [...chats].sort((a, b) => b.last_activity_at - a.last_activity_at)
  const newest = sorted[0] as Chat
  const live = sorted.filter((c) => !c.archived)
  const snoozes = live.filter((c) => isSnoozed(c, now)).map((c) => c.snoozed_until as number)
  const withPreview = sorted.find((c) => c.last_message)
  const reaction = sorted
    .flatMap((c) => c.last_reaction ?? [])
    .reduce<ReactionPreview | undefined>(
      (a, b) => (a && a.timestamp >= b.timestamp ? a : b),
      undefined,
    )
  const merged = sorted.length > 1 && !!contact

  return {
    key,
    contactId: contact?.id ?? newest.contact_id,
    title:
      merged || (contact && newest.kind === 'dm')
        ? (contact?.display_name ?? newest.title)
        : newest.title,
    avatarUrl:
      (contact && newest.kind === 'dm' ? contact.avatar_url : undefined) ?? newest.avatar_url,
    kind: newest.kind,
    chats: sorted,
    chatIds: sorted.map((c) => c.id),
    networks: [...new Set(sorted.map((c) => c.network))],
    accountIds: [...new Set(sorted.map((c) => c.account_id))],
    unread: sorted.reduce((sum, c) => sum + c.unread_count, 0),
    mentions: sorted.reduce((sum, c) => sum + c.mentions, 0),
    lastMessage: withPreview?.last_message,
    lastReaction:
      reaction && reaction.timestamp >= (withPreview?.last_message?.timestamp ?? 0)
        ? reaction
        : undefined,
    lastActivityAt: newest.last_activity_at,
    archived: sorted.every((c) => c.archived),
    pinned: sorted.some((c) => c.pinned),
    lowPriority: live.length > 0 && live.every((c) => c.low_priority),
    request: sorted.every((c) => c.request),
    blocked: sorted.every((c) => c.blocked),
    labels: [...new Set(sorted.flatMap((c) => c.labels))],
    muted: live.length > 0 && live.every((c) => isMuted(c, now)),
    snoozedUntil: live.length > 0 && snoozes.length === live.length ? Math.min(...snoozes) : null,
  }
}

interface Built {
  members: Chat[]
  contact: Contact | undefined
  /** Mutes and snoozes end by themselves: the result holds from `from` until just before `until`. */
  from: number
  until: number
  conversation: Conversation
}

/** The last conversation built for a chat (the first of its group). Chats are never mutated. */
const builtFor = new WeakMap<Chat, Built>()

/**
 * Gives back the same object as long as nothing it was made from changed. One new message then
 * rebuilds one conversation instead of thousands, and only the row it belongs to renders again.
 */
function buildCached(
  key: string,
  members: Chat[],
  contact: Contact | undefined,
  now: number,
): Conversation {
  const first = members[0] as Chat
  const known = builtFor.get(first)
  if (
    known &&
    known.contact === contact &&
    known.conversation.key === key &&
    now >= known.from &&
    now < known.until &&
    known.members.length === members.length &&
    known.members.every((c, i) => c === members[i])
  )
    return known.conversation
  let from = -Infinity
  let until = Infinity
  for (const c of members) {
    for (const at of [c.muted_until, c.snoozed_until]) {
      if (typeof at !== 'number') continue
      if (at > now) until = Math.min(until, at)
      else from = Math.max(from, at)
    }
  }
  const conversation = build(key, members, contact, now)
  builtFor.set(first, { members, contact, from, until, conversation })
  return conversation
}

/**
 * Groups DMs of the same contact into one conversation, on every network and every account of the
 * user; everything else stands alone.
 */
export function buildConversations(
  chats: readonly Chat[],
  contacts: Record<string, Contact>,
  now: number,
): Conversation[] {
  const groups: Chat[][] = []
  const byContact = new Map<string, Chat[]>()
  for (const chat of chats) {
    if (isStatusChat(chat)) continue
    const key = personOf(chat)
    const list = key ? byContact.get(key) : undefined
    if (list) {
      list.push(chat)
      continue
    }
    const group = [chat]
    if (key) byContact.set(key, group)
    groups.push(group)
  }
  const conversations = groups.map((members) => {
    const first = members[0] as Chat
    const contact = first.contact_id ? contacts[first.contact_id] : undefined
    return buildCached(conversationKey(first), members, contact, now)
  })
  return conversations.sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || b.lastActivityAt - a.lastActivityAt,
  )
}

/** Chats that only show under their own label: hidden there, snoozed or outside active hours. */
function isTuckedAway(c: Conversation, filter: InboxFilter): boolean {
  return c.labels.some((id) => {
    const label = filter.labels[id]
    return !!label && (label.hide_from_inbox || isLabelQuiet(label, filter.now))
  })
}

/** Only when every account it is on is hidden: a person you also talk to elsewhere stays. */
export function isHidden(c: Conversation, hidden: readonly string[]): boolean {
  return hidden.length > 0 && c.accountIds.every((id) => hidden.includes(id))
}

export function filterConversations(
  conversations: Conversation[],
  filter: InboxFilter,
): Conversation[] {
  const { tab, network, account, label, drafts } = filter
  // Opening one network or label shows everything in it.
  const hidden = network || label ? [] : (filter.hidden ?? [])
  return conversations.filter((c) => {
    if (network && !c.networks.includes(network)) return false
    if (account && !c.accountIds.includes(account)) return false
    if (label && !c.labels.includes(label)) return false
    if (isHidden(c, hidden)) return false
    if (tab === 'archived') return c.archived
    if (tab === 'drafts') return !!drafts[c.key]
    if (c.archived) return false
    if (tab === 'requests') return c.request
    if (c.request) return false
    if (tab === 'later') return c.snoozedUntil !== null
    if (c.snoozedUntil !== null) return false
    if (tab === 'low') return c.lowPriority
    if (label) return tab !== 'unread' || c.unread > 0
    if (tab === 'channels') return c.kind === 'channel'
    if (c.kind === 'channel' && !filter.channelsInInbox) return false
    if (c.lowPriority || isTuckedAway(c, filter)) return false
    switch (tab) {
      case 'unread':
        return c.unread > 0
      case 'people':
        return c.kind === 'dm'
      case 'groups':
        return c.kind !== 'dm' && c.kind !== 'channel'
      case 'unanswered':
        return c.kind === 'dm' && !!c.lastMessage && !c.lastMessage.is_me
      default:
        return true
    }
  })
}

/** The photo to show: of the person, or with one chat picked the one they have on that account. */
export function photoOf(
  conversation: Conversation,
  chatId: string | null,
  contact?: Contact,
): string | undefined {
  const chat = conversation.chats.find((c) => c.id === chatId)
  if (!chat) return conversation.avatarUrl
  const there = contact?.identities.filter((i) => i.network === chat.network) ?? []
  // Without a photo there it stays empty: one of another account would be misleading.
  return chat.avatar_url ?? (there.length === 1 ? there[0]?.avatar_url : undefined)
}

/** Chat that new messages should go to by default: the network of the latest incoming message. */
export function defaultChatId(conversation: Conversation, lastIncomingChatId?: string): string {
  if (lastIncomingChatId && conversation.chatIds.includes(lastIncomingChatId))
    return lastIncomingChatId
  return conversation.chatIds[0] as string
}
