import { Bot, ChevronRight } from 'lucide-react'
import type { Message } from '@/api/types'

/** Says that an AI agent wrote a message, and not the person. */
export function AgentLabel({ message }: { message: Message }) {
  if (!message.agent || message.deleted) return null
  return (
    <span className="fwd">
      <Bot size={13} aria-hidden="true" />
      <span>Agent</span>
    </span>
  )
}

/** What agents wrote after each other, as one line that opens. */
export function AgentRun({
  messages,
  onOpen,
}: {
  messages: Message[]
  onOpen: (messages: Message[]) => void
}) {
  const files = messages.reduce((n, m) => n + m.attachments.length, 0)
  return (
    <button type="button" className="agent-run" onClick={() => onOpen(messages)}>
      <Bot size={13} aria-hidden="true" />
      <span>{messages.length === 1 ? '1 agent message' : `${messages.length} agent messages`}</span>
      {files > 0 && <span>{files === 1 ? '1 file' : `${files} files`}</span>}
      <ChevronRight size={13} aria-hidden="true" />
    </button>
  )
}
