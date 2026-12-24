import type { Message, NetworkID, Typed } from '@/api/types'
import { dayDiff, formatDayLabel } from './time'

const GROUP_GAP_MS = 5 * 60_000

export type TimelineItem =
  | { type: 'day'; id: string; label: string }
  | {
      type: 'network'
      id: string
      network: NetworkID
      accountId: string
      dayLabel: string
      newDay: boolean
    }
  | { type: 'unread'; id: string; count: number }
  | { type: 'notice'; id: string; message: Message }
  /** People who began to write between two messages and sent nothing. */
  | { type: 'typed'; id: string; entries: Typed[] }
  /** Messages of AI agents that stand in one line. */
  | { type: 'agents'; id: string; messages: Message[] }
  | {
      type: 'message'
      id: string
      message: Message
      firstInGroup: boolean
      lastInGroup: boolean
      showSender: boolean
      /** The time stands under the message; otherwise it only shows on hover. */
      timeBelow: boolean
      /** Photos that came one after the other: this message and the ones that follow it. */
      album?: Message[]
    }

export interface TimelineOptions {
  now: number
  /** Show a separator whenever the network changes (merged conversations). */
  separateNetworks: boolean
  /** Chats where incoming messages show the sender's name. */
  groupChatIds: ReadonlySet<string>
  firstUnreadId?: string
  unreadCount?: number
  hideDeleted?: boolean
  /** Fold the messages of AI agents, except the ones in `openAgents`. */
  hideAgents?: boolean
  openAgents?: ReadonlySet<string>
  /** Who began to write and sent nothing, oldest first. */
  typed?: Typed[]
  /** These are old messages, with newer ones that are not loaded: nothing stands after them. */
  past?: boolean
}

/** Finds the oldest of the last `count` incoming messages. */
export function findFirstUnreadId(messages: Message[], count: number): string | undefined {
  if (count <= 0) return undefined
  let seen = 0
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i] as Message
    if (m.sender.is_me || m.kind === 'system' || m.kind === 'notice') continue
    seen += 1
    if (seen === count) return m.id
  }
  return messages.find((m) => !m.sender.is_me)?.id
}

function sameGroup(prev: Message, next: Message): boolean {
  return (
    prev.chat_id === next.chat_id &&
    prev.sender.id === next.sender.id &&
    prev.sender.is_me === next.sender.is_me &&
    !prev.agent === !next.agent &&
    next.timestamp - prev.timestamp < GROUP_GAP_MS
  )
}

const ALBUM_GAP_MS = 2 * 60_000

/** A photo or video with nothing of its own to say, so it can stand in one picture with others. */
function bare(m: Message): boolean {
  return (
    !m.deleted &&
    m.status !== 'failed' &&
    m.text === '' &&
    !m.reply_to &&
    !m.forwarded &&
    !m.thread_count &&
    !m.bookmarked_at &&
    m.reactions.length === 0 &&
    m.attachments.length > 0 &&
    m.attachments.every(
      (a) =>
        (a.kind === 'image' || a.kind === 'video') &&
        (!a.state || a.state === 'queued' || a.state === 'on_demand'),
    )
  )
}

/** Whether an item is about this message, also as one of the photos in an album. */
export const holds = (item: TimelineItem, id: string | null | undefined): boolean =>
  item.type === 'message' && (item.message.id === id || !!item.album?.some((m) => m.id === id))

/** Flattens messages (oldest first) into separators and grouped message rows. */
export function buildTimeline(messages: Message[], options: TimelineOptions): TimelineItem[] {
  const items: TimelineItem[] = []
  let prev: Message | null = null
  // A notice ends a group but not the day, so the day is tracked apart from `prev`.
  let lastTimestamp: number | null = null
  let lastNetwork: NetworkID | null = null
  let lastAccount: string | null = null
  let lastMessageIndex = -1

  // What is older than the first message belongs to a page that is not loaded yet.
  const typed = (options.typed ?? []).filter((e) => e.to >= (messages[0]?.timestamp ?? Infinity))
  const addTyped = (until: number): void => {
    while (typed[0] && typed[0].to < until) {
      const entry = typed.shift() as Typed
      if (lastTimestamp !== null && dayDiff(lastTimestamp, entry.to) !== 0) {
        const label = formatDayLabel(entry.to, options.now)
        items.push({ type: 'day', id: `day:typed:${entry.id}`, label })
      }
      lastTimestamp = entry.to
      const above = items.at(-1)
      if (above?.type === 'typed' && !entry.voice && !above.entries[0]?.voice)
        above.entries.push(entry)
      else items.push({ type: 'typed', id: `typed:${entry.id}`, entries: [entry] })
      prev = null
    }
  }

  for (const message of messages) {
    if (options.hideDeleted && message.deleted) continue
    // Answers in a thread stay there; the first message shows how many there are.
    if (message.thread_root && message.thread_root !== message.id) continue
    addTyped(message.timestamp)
    const newDay = lastTimestamp === null || dayDiff(lastTimestamp, message.timestamp) !== 0
    // A merged timeline says where each run of messages came in: network and account.
    const newNetwork =
      options.separateNetworks &&
      (message.network !== lastNetwork || message.account_id !== lastAccount)
    const dayLabel = formatDayLabel(message.timestamp, options.now)

    if (newNetwork) {
      items.push({
        type: 'network',
        id: `net:${message.id}`,
        network: message.network,
        accountId: message.account_id,
        dayLabel,
        newDay,
      })
    } else if (newDay) {
      items.push({ type: 'day', id: `day:${message.id}`, label: dayLabel })
    }
    lastNetwork = message.network
    lastAccount = message.account_id
    lastTimestamp = message.timestamp

    const unreadHere = message.id === options.firstUnreadId && (options.unreadCount ?? 0) > 0
    if (unreadHere) {
      items.push({ type: 'unread', id: 'unread', count: options.unreadCount ?? 0 })
    }

    if (message.kind === 'system' || message.kind === 'notice') {
      items.push({ type: 'notice', id: message.id, message })
      prev = null
      continue
    }

    if (options.hideAgents && message.agent && !options.openAgents?.has(message.id)) {
      const above = items.at(-1)
      if (above?.type === 'agents') above.messages.push(message)
      else items.push({ type: 'agents', id: `agents:${message.id}`, messages: [message] })
      prev = null
      continue
    }

    const grouped = !!prev && !newDay && !newNetwork && !unreadHere && sameGroup(prev, message)
    const above = grouped && lastMessageIndex === items.length - 1 ? items[lastMessageIndex] : null
    if (
      above?.type === 'message' &&
      prev &&
      message.timestamp - prev.timestamp < ALBUM_GAP_MS &&
      bare(prev) &&
      bare(message)
    ) {
      above.album = [...(above.album ?? [above.message]), message]
      prev = message
      continue
    }
    if (grouped && lastMessageIndex >= 0) {
      const before = items[lastMessageIndex]
      if (before?.type === 'message') before.lastInGroup = false
    }
    lastMessageIndex = items.length
    items.push({
      type: 'message',
      id: message.client_txn_id ?? message.id,
      message,
      firstInGroup: !grouped,
      lastInGroup: true,
      timeBelow: true,
      showSender: !grouped && !message.sender.is_me && options.groupChatIds.has(message.chat_id),
    })
    prev = message
  }
  if (!options.past) addTyped(Infinity)
  // A time stands under a message only when the conversation pauses after it: a pause of
  // five minutes, a day or network change, or the end. Quick back and forth stays calm.
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (item?.type !== 'message') continue
    const next = items[i + 1]
    item.timeBelow =
      item.lastInGroup &&
      (next?.type !== 'message' ||
        next.message.timestamp - (item.album?.at(-1) ?? item.message).timestamp >= GROUP_GAP_MS)
  }
  return items
}

/** A highlight that was brought into view, and when. */
export interface Placed {
  id: string
  at: number
}

/**
 * Whether the reader moved on after `id` was brought into view. Pages that load while they scroll
 * must not pull them back to it.
 */
export const movedOn = (placed: Placed | null, id: string, lastInput: number): boolean =>
  placed?.id === id && lastInput > placed.at
