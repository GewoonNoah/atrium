import type { Message } from '@/api/types'

// Every message that changes, also one too old to be in an open chat. Pages that show old photos
// and files listen here, because the store only keeps what the chats themselves show.

type Listener = (message: Message) => void
const listeners = new Set<Listener>()

export function announceMessage(message: Message): void {
  for (const listener of listeners) listener(message)
}

/** Calls back for each message that changes; the answer stops it. */
export function onMessageChange(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
