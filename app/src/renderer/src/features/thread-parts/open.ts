import type { Attachment, Message } from '@/api/types'
import { useStore } from '@/store'
import { browse } from '../viewer/kind'

/** Opens the viewer, with everything of the same kind in the chat to browse. */
export function openInViewer(message: Message, attachment: Attachment): void {
  const { messages, past, setLightbox } = useStore.getState()
  // After a jump far back the message is among the old ones that are on the screen.
  const old = past?.messages.some((m) => m.id === message.id)
    ? past.messages.filter((m) => m.chat_id === message.chat_id)
    : undefined
  setLightbox(browse(old ?? messages[message.chat_id] ?? [message], message, attachment))
}
