import type { HotkeyId } from './hotkeys'

/**
 * Remembers in which chat the user is busy: they wrote in it or clicked in it. When the message
 * field loses the focus there, a letter is still meant as text and never as a shortcut that
 * archives the chat. Coming to a chat with the keyboard, or going to the list, ends it.
 */
let busyIn: string | null = null

export function markWriting(key: string | null): void {
  busyIn = key
}

/** Ask this for every key: another chat, or none, means that the user moved on. */
export function isWritingIn(activeKey: string | null): boolean {
  if (busyIn !== activeKey) busyIn = null
  return busyIn !== null
}

/** Whether a key without a modifier is text for the chat, and not for the message pointed at. */
export function isText(key: string, id: HotkeyId | null, onMessage: boolean): boolean {
  if (!/^[\p{L}\p{N}]$/u.test(key)) return false
  if (!onMessage) return true
  return id ? id !== 'reply' && !id.startsWith('msg') : !/^[1-8]$/.test(key)
}
