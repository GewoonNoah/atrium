import { Copy, Forward, MessageCircle } from 'lucide-react'
import { useState } from 'react'
import type { Message } from '@/api/types'
import { Avatar } from '@/components/Avatar'
import { useNetwork } from '@/components/NetworkBadge'
import { displayName } from '@/lib/files'
import { cardOf } from '@/lib/phone'
import { useStore } from '@/store'
import { openPersonChat } from '../chatActions'
import { useMembers } from '../members'
import { copyText } from '../messageActions'
import { Floating } from './Floating'

interface Props {
  message: Message
  anchor: HTMLElement
  onClose: () => void
}

/** Who wrote a message in a group: photo, number or username, and the way to a chat with them. */
export function SenderCard({ message, anchor, onClose }: Props) {
  const { sender, chat_id: chatId, account_id: accountId } = message
  const chat = useStore((s) => s.chats[chatId])
  const { name: network } = useNetwork(chat?.network ?? '')
  const { people } = useMembers(chatId)
  const [busy, setBusy] = useState(false)
  const person = people?.find((p) => p.id === sender.id)
  const name = displayName(sender.name) || 'Unknown'
  const handle = person?.handle
  const contact = person && cardOf([person])
  // A channel can post under its own name, and nobody can write to that.
  const reachable = !!person || chat?.kind !== 'channel'

  const write = (): void => {
    if (busy) return
    setBusy(true)
    void openPersonChat(accountId, sender.id).then((opened) => {
      if (opened) onClose()
      else setBusy(false)
    })
  }

  return (
    <Floating anchor={{ el: anchor }} label={name} className="sender-card" onClose={onClose}>
      <div className="sender-head">
        {/* The viewer takes over the window, so the card makes room for it. */}
        <span onClick={onClose}>
          <Avatar
            name={sender.name}
            seed={sender.id}
            url={sender.avatar_url ?? person?.avatar_url}
            size={64}
            zoom
          />
        </span>
        <span className="sender-text">
          <b className="truncate">
            <bdi>{name}</bdi>
          </b>
          <span className="truncate">
            {network}
            {person?.admin && <> · {'Admin'}</>}
          </span>
        </span>
      </div>
      {handle && handle !== sender.name && (
        <div className="sender-handle">
          <span className="truncate">
            <bdi>{handle}</bdi>
          </span>
          <button
            type="button"
            className="icon-btn small"
            aria-label={`Copy ${handle}`}
            title="Copy"
            onClick={() => copyText(handle)}
          >
            <Copy size={13} aria-hidden="true" />
          </button>
        </div>
      )}
      {reachable && (
        <button
          type="button"
          className="btn primary"
          data-autofocus
          disabled={busy}
          onClick={write}
        >
          <MessageCircle size={14} aria-hidden="true" /> Send message
        </button>
      )}
      {contact && (
        <button
          type="button"
          className="btn"
          onClick={() => {
            onClose()
            useStore.getState().openDialog({ type: 'share-contact', contact })
          }}
        >
          <Forward size={14} aria-hidden="true" /> Forward contact
        </button>
      )}
    </Floating>
  )
}
