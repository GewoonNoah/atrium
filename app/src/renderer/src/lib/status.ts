import type { Chat, Message, NetworkID } from '@/api/types'

/** WhatsApp and Instagram show an update for a day. */
export const STATUS_TTL_MS = 24 * 60 * 60_000

/** The updates one person posted in the last day, oldest first. */
export interface StatusGroup {
  id: string
  name: string
  avatarUrl?: string
  isMe: boolean
  network: NetworkID
  items: Message[]
  latestAt: number
  /** Index of the first update that was not looked at, or -1. */
  firstNew: number
}

/** The chat a network uses to collect updates: not a conversation, so it stays out of the inbox. */
export const isStatusChat = (chat: Pick<Chat, 'kind'>): boolean => chat.kind === 'status'

let found: { chats: Record<string, Chat>; ids: string[] } | undefined

/**
 * The chats that hold statuses. Every part that shows them asks this at every change of the store,
 * so it only goes through all the chats when those changed.
 */
export function statusChatIds(chats: Record<string, Chat>): string[] {
  if (found?.chats !== chats) {
    const ids: string[] = []
    for (const id in chats) if (chats[id] && isStatusChat(chats[id])) ids.push(id)
    found = { chats, ids }
  }
  return found.ids
}

/** The times in `seen` that are later than what is known. */
export const newerSeen = (
  known: Record<string, number>,
  seen: Record<string, number>,
): Record<string, number> =>
  Object.fromEntries(Object.entries(seen).filter(([id, at]) => at > (known[id] ?? 0)))

/** The networks that have updates, by ID, with how many people posted something new there. */
export function statusNetworks(groups: StatusGroup[]): { id: NetworkID; fresh: number }[] {
  const fresh = new Map<NetworkID, number>()
  for (const g of groups) {
    fresh.set(g.network, (fresh.get(g.network) ?? 0) + (g.firstNew >= 0 ? 1 : 0))
  }
  return [...fresh]
    .map(([id, count]) => ({ id, fresh: count }))
    .sort((a, b) => (a.id < b.id ? -1 : 1))
}

/** One group per person: your own first, then people with something new, then the rest. */
export function groupStatuses(
  messages: Message[],
  seen: Record<string, number>,
  now: number,
): StatusGroup[] {
  const groups = new Map<string, StatusGroup>()
  for (const m of [...messages].sort((a, b) => a.timestamp - b.timestamp)) {
    if (m.deleted || m.kind === 'system' || m.kind === 'notice') continue
    if (now - m.timestamp >= STATUS_TTL_MS) continue
    if (!m.text && m.attachments.length === 0) continue
    const id = m.sender.is_me ? `me:${m.network}` : m.sender.id
    let group = groups.get(id)
    if (!group) {
      group = {
        id,
        name: '',
        isMe: m.sender.is_me,
        network: m.network,
        items: [],
        latestAt: 0,
        firstNew: -1,
      }
      groups.set(id, group)
    }
    group.name = m.sender.is_me ? 'You' : m.sender.name || group.name || 'Unknown'
    group.avatarUrl = m.sender.avatar_url ?? group.avatarUrl
    group.latestAt = m.timestamp
    if (!m.sender.is_me && group.firstNew < 0 && m.timestamp > (seen[id] ?? 0)) {
      group.firstNew = group.items.length
    }
    group.items.push(m)
  }
  const rank = (g: StatusGroup): number => (g.isMe ? 0 : g.firstNew >= 0 ? 1 : 2)
  return [...groups.values()].sort((a, b) => rank(a) - rank(b) || b.latestAt - a.latestAt)
}
