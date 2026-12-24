import type { Attachment, Message } from '@/api/types'
import { useStore } from '@/store'
import { browse } from '../viewer/kind'

/** Opens the viewer, with everything of the same kind in the chat to browse. */
export function openInViewer(message: Message, attachment: Attachment): void {
  const { messages, setLightbox } = useStore.getState()
  setLightbox(browse(messages[message.chat_id] ?? [message], message, attachment))
}
