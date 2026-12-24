import type { Call, Chat, Message } from '@/api/types'
import type { Conversation } from '@/lib/merge'

/** How long a call takes, as 4:05 or 1:04:05. */
export function clock(ms: number): string {
  const all = Math.max(0, Math.floor(ms / 1000))
  const two = (n: number): string => String(n).padStart(2, '0')
  const hours = Math.floor(all / 3600)
  const minutes = Math.floor((all % 3600) / 60)
  return `${hours ? `${hours}:${two(minutes)}` : minutes}:${two(all % 60)}`
}

/** What the call is doing. Once it goes on, its length says enough. */
export function callStatus(call: Call): string {
  switch (call.state) {
    case 'ringing':
      return call.outgoing ? 'Ringing…' : 'Connecting…'
    case 'connecting':
      return 'Connecting…'
    case 'active':
      return ''
  }
  switch (call.reason) {
    case 'declined':
      return 'Call declined'
    case 'busy':
      return 'On another call'
    case 'no_answer':
      return 'No answer'
    case 'elsewhere':
      return 'Answered on another device'
    case 'lost':
      return 'The connection was lost'
    case 'failed':
      return 'The call could not connect'
  }
  return 'Call ended'
}

/**
 * The chat to call in. A person can have several: the one that is shown on its own, or else the
 * first where Atrium can call. Null hides the buttons.
 */
export function callChat(conversation: Conversation, lane: string | null) {
  const usable = conversation.chats.filter(canCallBack)
  if (lane) return usable.find((c) => c.id === lane) ?? null
  return usable[0] ?? null
}

/** Whether it is a call that this person missed: the ones to look at. */
export const isMissed = (m: Message): boolean => m.call?.result === 'missed' && !m.sender.is_me

/** What kind of call it was. The core has the same words for lists of chats. */
export function recordTitle(m: Message): string {
  const { group, video, result } = m.call ?? {}
  if (group) return 'Group call'
  if (isMissed(m)) return video ? 'Missed video call' : 'Missed call'
  if (!result && !m.sender.is_me) return video ? 'Incoming video call' : 'Incoming call'
  return video ? 'Video call' : 'Voice call'
}

/** How it went: how long it took, or why nobody talked. Empty when there is nothing to add. */
export function recordDetail(m: Message): string {
  switch (m.call?.result) {
    case 'answered':
      return m.call.seconds ? clock(m.call.seconds * 1000) : 'Answered'
    case 'missed':
      return m.sender.is_me ? 'No answer' : ''
    case 'declined':
      return m.sender.is_me ? 'Call declined' : 'You declined'
    case 'busy':
      return 'On another call'
    case 'elsewhere':
      return 'Answered on another device'
    case 'failed':
      return 'The call could not connect'
  }
  return ''
}

/** Whether Atrium can call in the chat of a call that was. */
export const canCallBack = (chat: Chat | undefined): chat is Chat =>
  !!chat?.capabilities.call && !chat.blocked && !chat.request && !chat.read_only
