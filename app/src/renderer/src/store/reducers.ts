import type {
  Account,
  Chat,
  Contact,
  Label,
  MergeSuggestion,
  Message,
  MessageStatus,
  Network,
  Receipt,
  Reminder,
  Scheduled,
  StreamEvent,
} from '@/api/types'
import { updateChats } from '@/lib/chatList'

export interface TypingState {
  senderName: string
  at: number
}

/**
 * A stretch of old messages that is shown instead of the newest ones, after a jump. It is kept
 * apart from `messages`: that list always runs up to the newest message, and this one does not.
 */
export interface PastWindow {
  /** The conversation it is shown in, and the chats it was made of. */
  key: string
  chatIds: string[]
  /** Oldest first. */
  messages: Message[]
  /** It holds everything stored from the first of these times up to the second. */
  from: number
  to: number
  hasMore: boolean
  loadingOlder: boolean
  loadingNewer: boolean
}

export interface DataState {
  past: PastWindow | null
  networks: Record<string, Network>
  accounts: Record<string, Account>
  chats: Record<string, Chat>
  contacts: Record<string, Contact>
  suggestions: MergeSuggestion[]
  /** Messages per chat, oldest first. */
  messages: Record<string, Message[]>
  typing: Record<string, TypingState>
  labels: Record<string, Label>
  reminders: Record<string, Reminder>
  scheduled: Record<string, Scheduled>
  /** How far everyone has read, per chat and person. */
  receipts: Record<string, Record<string, Receipt>>
}

export const emptyData: DataState = {
  networks: {},
  accounts: {},
  chats: {},
  contacts: {},
  suggestions: [],
  messages: {},
  past: null,
  typing: {},
  labels: {},
  reminders: {},
  scheduled: {},
  receipts: {},
}

export function indexById<T extends { id: string }>(items: T[]): Record<string, T> {
  const out: Record<string, T> = {}
  for (const item of items) out[item.id] = item
  return out
}

/** Failed is as far as pending: the network can refuse what is on its way, not what was sent. */
const STATUS_RANK: Record<MessageStatus, number> = {
  failed: 1,
  pending: 1,
  sent: 2,
  delivered: 3,
  read: 4,
}

/** On its way to the core, which has not given it its own number and time yet. */
const isLeaving = (m: Message): boolean => m.status === 'pending' && m.id.startsWith('pending:')

/**
 * Oldest first, and what is still leaving under everything else. Its time is of the clock here, and
 * that of the core can differ or be later by the way to it: messages would change places for a moment.
 * Networks such as WhatsApp only give whole seconds: within one, the order of the core counts.
 */
export function byTime(a: Message, b: Message): number {
  return (
    Number(isLeaving(a)) - Number(isLeaving(b)) ||
    a.timestamp - b.timestamp ||
    (a.order ?? 0) - (b.order ?? 0) ||
    a.id.localeCompare(b.id)
  )
}

/** Whether a change of a message can give it another place in the list. */
const moves = (before: Message, after: Message): boolean =>
  before.timestamp !== after.timestamp ||
  before.order !== after.order ||
  isLeaving(before) !== isLeaving(after)

/** A message with your reaction added or taken away, until the core answers. */
export function withReaction(message: Message, key: string, on: boolean): Message {
  const old = message.reactions.find((r) => r.key === key)
  if (!!old?.me === on) return message
  if (!old) {
    const mine = { key, count: 1, me: true, senders: ['You'] }
    return { ...message, reactions: [...message.reactions, mine] }
  }
  const others = old.senders.filter((name) => name !== 'You')
  const next = {
    key,
    count: old.count + (on ? 1 : -1),
    me: on,
    senders: on ? [...others, 'You'] : others,
  }
  return {
    ...message,
    reactions: message.reactions.flatMap((r) => (r !== old ? [r] : next.count > 0 ? [next] : [])),
  }
}

function mergeMessage(existing: Message, incoming: Message): Message {
  const merged: Message = {
    ...incoming,
    client_txn_id: incoming.client_txn_id ?? existing.client_txn_id,
  }
  if (
    existing.id === incoming.id &&
    existing.status !== 'failed' &&
    STATUS_RANK[existing.status] > STATUS_RANK[incoming.status] &&
    !incoming.edited_at
  ) {
    merged.status = existing.status
  }
  return JSON.stringify(merged) === JSON.stringify(existing) ? existing : merged
}

/**
 * Inserts or replaces a message. A server message replaces the optimistic one that carries the
 * same `client_txn_id`, and a late, older delivery status never overwrites a newer one.
 */
export function upsertMessage(list: Message[] | undefined, incoming: Message): Message[] {
  const current = list ?? []
  const index = current.findIndex(
    (m) =>
      m.id === incoming.id ||
      (!!incoming.client_txn_id && m.client_txn_id === incoming.client_txn_id),
  )
  if (index < 0) {
    const last = current[current.length - 1]
    const next = [...current, incoming]
    return last && byTime(last, incoming) > 0 ? next.sort(byTime) : next
  }
  const existing = current[index] as Message
  const merged = mergeMessage(existing, incoming)
  if (merged === existing) return current
  const next = [...current]
  next[index] = merged
  return moves(existing, merged) ? next.sort(byTime) : next
}

export function upsertMessages(
  messages: Record<string, Message[]>,
  incoming: Message[],
): Record<string, Message[]> {
  const byChat = new Map<string, Message[]>()
  for (const message of incoming) {
    const list = byChat.get(message.chat_id)
    if (list) list.push(message)
    else byChat.set(message.chat_id, [message])
  }
  let out = messages
  for (const [chatId, list] of byChat) {
    const next = upsertPage(messages[chatId], list)
    if (next === messages[chatId]) continue
    if (out === messages) out = { ...messages }
    out[chatId] = next
  }
  return out
}

/**
 * upsertMessage for a whole page of one chat: one copy and at most one sort. Messages that did
 * not change keep their object, so opening a chat again does not render every row again.
 */
function upsertPage(list: Message[] | undefined, incoming: Message[]): Message[] {
  // Most live events bring one message. One scan is cheaper than indexing the whole chat twice.
  if (incoming.length === 1) return upsertMessage(list, incoming[0] as Message)
  const next = [...(list ?? [])]
  const byId = new Map<string, number>()
  const byTxn = new Map<string, number>()
  const note = (m: Message, index: number): void => {
    if (!byId.has(m.id)) byId.set(m.id, index)
    if (m.client_txn_id && !byTxn.has(m.client_txn_id)) byTxn.set(m.client_txn_id, index)
  }
  next.forEach(note)
  let changed = !list
  let sorted = true
  for (const message of incoming) {
    const index = Math.min(
      byId.get(message.id) ?? Infinity,
      (message.client_txn_id ? byTxn.get(message.client_txn_id) : undefined) ?? Infinity,
    )
    const existing = next[index]
    if (!existing) {
      const last = next[next.length - 1]
      if (last && byTime(last, message) > 0) sorted = false
      next.push(message)
      note(message, next.length - 1)
      changed = true
      continue
    }
    const merged = mergeMessage(existing, message)
    if (merged === existing) continue
    next[index] = merged
    note(merged, index)
    if (moves(existing, merged)) sorted = false
    changed = true
  }
  if (!changed) return list as Message[]
  return sorted ? next : next.sort(byTime)
}

/**
 * Changes what the old window holds, and adds what arrives for the time it covers. Anything newer
 * stays out: between it and the window there are messages that are not loaded.
 */
export function patchPast(past: PastWindow | null, incoming: Message[]): PastWindow | null {
  if (!past) return past
  let messages = past.messages
  for (const message of incoming) {
    if (!past.chatIds.includes(message.chat_id)) continue
    const within = message.timestamp >= past.from && message.timestamp <= past.to
    if (within || messages.some((m) => m.id === message.id))
      messages = upsertMessage(messages, message)
  }
  return messages === past.messages ? past : { ...past, messages }
}

/**
 * Takes in a message that was asked for here, such as one with a new reaction. One of the old
 * window does not go into the newest messages, where it would stand alone after a gap.
 */
export function showMessage(
  state: Pick<DataState, 'messages' | 'past'>,
  message: Message,
): Pick<DataState, 'messages' | 'past'> {
  const past = patchPast(state.past, [message])
  const onlyOld =
    past !== state.past && !state.messages[message.chat_id]?.some((m) => m.id === message.id)
  return { past, messages: onlyOld ? state.messages : upsertMessages(state.messages, [message]) }
}

export function removePast(past: PastWindow | null, id: string): PastWindow | null {
  if (!past?.messages.some((m) => m.id === id)) return past
  return { ...past, messages: past.messages.filter((m) => m.id !== id) }
}

export function removeMessage(
  messages: Record<string, Message[]>,
  chatId: string,
  id: string,
): Record<string, Message[]> {
  const list = messages[chatId]
  if (!list?.some((m) => m.id === id)) return messages
  return { ...messages, [chatId]: list.filter((m) => m.id !== id) }
}

/** Only while it waits here: news from the core can be faster than an answer that got lost. */
export function markFailed(
  messages: Record<string, Message[]>,
  chatId: string,
  txn: string,
  error: string,
): Record<string, Message[]> {
  const list = messages[chatId]
  if (!list) return messages
  return {
    ...messages,
    [chatId]: list.map((m) =>
      m.client_txn_id === txn && m.id.startsWith('pending:')
        ? { ...m, status: 'failed', error }
        : m,
    ),
  }
}

export function omit<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record
  const { [key]: _removed, ...rest } = record
  return rest
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Applies one stream event to the data state. Returns the same object when nothing changed. */
export function applyEvent(state: DataState, event: StreamEvent, now = Date.now()): DataState {
  const data = event.data
  switch (event.type) {
    case 'account.updated': {
      const account = data as Account
      return { ...state, accounts: { ...state.accounts, [account.id]: account } }
    }
    case 'account.removed': {
      const { id } = data as { id: string }
      const chats = Object.fromEntries(
        Object.entries(state.chats).filter(([, chat]) => chat.account_id !== id),
      )
      return { ...state, accounts: omit(state.accounts, id), chats }
    }
    case 'chats.updated': {
      const { chats } = data as { chats: Chat[] }
      return { ...state, chats: updateChats(state.chats, indexById(chats)) }
    }
    case 'chat.updated': {
      const chat = data as Chat
      return { ...state, chats: updateChats(state.chats, { [chat.id]: chat }) }
    }
    case 'chat.removed': {
      const { id } = data as { id: string }
      const past = state.past?.chatIds.includes(id) ? null : state.past
      return { ...state, past, chats: omit(state.chats, id), messages: omit(state.messages, id) }
    }
    case 'message.upserted': {
      const message = data as Message
      const past = patchPast(state.past, [message])
      return { ...state, past, messages: upsertMessages(state.messages, [message]) }
    }
    case 'message.removed': {
      const { id, chat_id } = data as { id: string; chat_id: string }
      const past = removePast(state.past, id)
      return { ...state, past, messages: removeMessage(state.messages, chat_id, id) }
    }
    case 'typing': {
      if (!isRecord(data)) return state
      const { chat_id, sender_name, typing } = data as {
        chat_id: string
        sender_name: string
        typing: boolean
      }
      if (!typing) {
        // In a group, one person who stops must not hide another who still types.
        const entry = state.typing[chat_id]
        if (sender_name && entry && entry.senderName !== sender_name) return state
        return { ...state, typing: omit(state.typing, chat_id) }
      }
      return {
        ...state,
        typing: { ...state.typing, [chat_id]: { senderName: sender_name, at: now } },
      }
    }
    case 'contact.updated': {
      const contact = data as Contact
      return { ...state, contacts: { ...state.contacts, [contact.id]: contact } }
    }
    case 'contact.removed': {
      const { id } = data as { id: string }
      return { ...state, contacts: omit(state.contacts, id) }
    }
    case 'label.updated': {
      const label = data as Label
      return { ...state, labels: { ...state.labels, [label.id]: label } }
    }
    case 'label.removed':
      return { ...state, labels: omit(state.labels, (data as { id: string }).id) }
    case 'reminder.updated': {
      const reminder = data as Reminder
      return { ...state, reminders: { ...state.reminders, [reminder.id]: reminder } }
    }
    case 'reminder.fired':
    case 'reminder.removed':
      return { ...state, reminders: omit(state.reminders, (data as { id: string }).id) }
    case 'scheduled.updated': {
      const scheduled = data as Scheduled
      return { ...state, scheduled: { ...state.scheduled, [scheduled.id]: scheduled } }
    }
    case 'scheduled.removed':
      return { ...state, scheduled: omit(state.scheduled, (data as { id: string }).id) }
    case 'receipt': {
      const receipt = data as Receipt
      const chat = { ...state.receipts[receipt.chat_id], [receipt.person_id]: receipt }
      return { ...state, receipts: { ...state.receipts, [receipt.chat_id]: chat } }
    }
    case 'suggestions.updated':
      return { ...state, suggestions: data as MergeSuggestion[] }
    default:
      return state
  }
}

/**
 * Applies a run of events in one pass. Consecutive chat updates and message upserts are merged,
 * so 500 events cost one copy of the chat list instead of 500 (it holds thousands of chats).
 */
export function applyEvents(state: DataState, events: StreamEvent[], now = Date.now()): DataState {
  let next = state
  let chats: Record<string, Chat> = {}
  let hasChats = false
  let messages: Message[] = []
  const flush = (): void => {
    if (hasChats) next = { ...next, chats: updateChats(next.chats, chats) }
    if (messages.length > 0) {
      const past = patchPast(next.past, messages)
      next = { ...next, past, messages: upsertMessages(next.messages, messages) }
    }
    chats = {}
    hasChats = false
    messages = []
  }
  for (const event of events) {
    if (event.type === 'chats.updated') {
      for (const chat of (event.data as { chats: Chat[] }).chats) chats[chat.id] = chat
      hasChats = true
    } else if (event.type === 'chat.updated') {
      // Order against message events does not matter; against removals it does, and those flush.
      const chat = event.data as Chat
      chats[chat.id] = chat
      hasChats = true
    } else if (event.type === 'message.upserted') {
      messages.push(event.data as Message)
    } else {
      flush()
      next = applyEvent(next, event, now)
    }
  }
  flush()
  return next
}
