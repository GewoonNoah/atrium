import type { Chat } from '@/api/types'

type Chats = Record<string, Chat>

/** The person whose conversation a direct chat is part of; undefined for one that stands alone. */
function personOf(chat: Chat): string | undefined {
  return chat.kind === 'dm' ? chat.contact_id || undefined : undefined
}

export function conversationKey(chat: Chat): string {
  const person = personOf(chat)
  return person ? `c:${person}` : `chat:${chat.id}`
}

/** The chat a network uses to collect updates: not a conversation, so it stays out of the inbox. */
export const isStatusChat = (chat: Pick<Chat, 'kind'>): boolean => chat.kind === 'status'

/** Keep insertion order to break ties when two chats have the same timestamp. */
export function groupChats(all: readonly Chat[]) {
  const groups: Chat[][] = []
  const byKey = new Map<string, number>()
  const statuses: string[] = []
  for (const chat of all) {
    if (isStatusChat(chat)) {
      statuses.push(chat.id)
      continue
    }
    const key = conversationKey(chat)
    const at = byKey.get(key)
    if (at === undefined) {
      byKey.set(key, groups.length)
      groups.push([chat])
    } else groups[at]!.push(chat)
  }
  return { groups, byKey, statuses }
}

type ChatList = ReturnType<typeof groupChats> & {
  all: readonly Chat[]
  positions: Map<string, number>
}

const lists = new WeakMap<Chats, ChatList>()

/** The rail, badge, open conversation and inbox share the same list. */
export function chatList(chats: Chats): ChatList {
  let list = lists.get(chats)
  if (!list) {
    const all = Object.values(chats)
    const positions = new Map<string, number>()
    for (const [i, chat] of all.entries()) positions.set(chat.id, i)
    list = { all, positions, ...groupChats(all) }
    lists.set(chats, list)
  }
  return list
}

/**
 * A message or a read receipt normally changes one chat, not which chats belong together.
 * Share the positions in that case. A new chat or a move to another person needs a fresh list.
 */
export function updateChats(chats: Chats, changes: Chats): Chats {
  const known = lists.get(chats)
  if (!known) return { ...chats, ...changes }
  const all = known.all.slice()
  const groups = known.groups.slice()
  for (const chat of Object.values(changes)) {
    const at = known.positions.get(chat.id)
    if (at === undefined) return { ...chats, ...changes }
    const old = all[at]!
    if (old.kind !== chat.kind || personOf(old) !== personOf(chat)) return { ...chats, ...changes }
    all[at] = chat
    const group = known.byKey.get(conversationKey(chat))
    if (group !== undefined) groups[group] = groups[group]!.map((c) => (c === old ? chat : c))
  }
  // We have the values already. Re-indexing them avoids enumerating thousands of properties.
  const next: Chats = Object.create(null)
  for (const chat of all) next[chat.id] = chat
  lists.set(next, { ...known, all, groups })
  return next
}
