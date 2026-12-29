import { Copy, Forward, MessageCircle, User } from 'lucide-react'
import { useState } from 'react'
import { ApiError } from '@/api/client'
import { getClient } from '@/api/session'
import type { ContactCard, ContactPhone, Message } from '@/api/types'
import { displayName } from '@/lib/files'
import { useStore } from '@/store'
import { errorMessage } from '../dialogs/kit'

/** "Forwarded" above a message, with the original sender when the network tells it. */
export function ForwardedLabel({ message }: { message: Message }) {
  if (!message.forwarded || message.deleted) return null
  const from = message.forwarded.from
  return (
    <span className="fwd">
      <Forward size={12} aria-hidden="true" />
      <span className="truncate">
        Forwarded{from ? ' from ' : ''}
        {from && <bdi>{displayName(from)}</bdi>}
      </span>
    </span>
  )
}

function copy(text: string): void {
  navigator.clipboard.writeText(text).then(
    () => useStore.getState().showToast('Copied', { tone: 'done' }),
    () => useStore.getState().showToast('Could not copy', { tone: 'error' }),
  )
}

/** The number in the form networks look people up with. */
function lookupNumber(phone: ContactPhone): string {
  return phone.digits ? `+${phone.digits.replace(/^\+/, '')}` : phone.number
}

function PhoneRow({ accountId, phone }: { accountId: string; phone: ContactPhone }) {
  const [busy, setBusy] = useState(false)
  const start = (): void => {
    if (busy) return
    setBusy(true)
    const { adoptChats, openChat, showToast } = useStore.getState()
    const client = getClient()
    void client
      .findPerson(accountId, lookupNumber(phone))
      .then((person) => client.startChat(accountId, person.id))
      .then(
        (chat) => {
          adoptChats([chat])
          openChat(chat.id)
        },
        (error: unknown) =>
          showToast(
            error instanceof ApiError && error.status === 404
              ? 'This number is not on this network'
              : errorMessage(error, 'Could not start a chat with this number'),
            { tone: 'error' },
          ),
      )
      .finally(() => setBusy(false))
  }
  return (
    <div className="contact-row">
      <span className="contact-value">
        <bdi>{phone.number}</bdi>
        {phone.label && <span className="contact-label">{phone.label}</span>}
      </span>
      <button type="button" className="btn" onClick={start} disabled={busy}>
        <MessageCircle size={13} aria-hidden="true" /> Start chat
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label={`Copy ${phone.number}`}
        title="Copy"
        onClick={() => copy(phone.number)}
      >
        <Copy size={14} aria-hidden="true" />
      </button>
    </div>
  )
}

function Card({ card, accountId }: { card: ContactCard; accountId: string }) {
  return (
    <div className="contact-card">
      <div className="contact-head">
        <span className="contact-icon" aria-hidden="true">
          <User size={18} />
        </span>
        <span className="contact-name">
          <b className="truncate">
            <bdi>{displayName(card.name) || 'Shared contact'}</bdi>
          </b>
          {card.org && (
            <span className="truncate">
              <bdi>{displayName(card.org)}</bdi>
            </span>
          )}
        </span>
      </div>
      {card.phones?.map((p) => (
        <PhoneRow key={p.number} accountId={accountId} phone={p} />
      ))}
      {card.emails?.map((email) => (
        <div className="contact-row" key={email}>
          <span className="contact-value">
            <bdi>{displayName(email)}</bdi>
          </span>
          <button
            type="button"
            className="icon-btn"
            aria-label={`Copy ${email}`}
            title="Copy"
            onClick={() => copy(email)}
          >
            <Copy size={14} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  )
}

/** Shared contacts of a message: name, numbers and a way to start a chat. */
export function ContactCards({ message }: { message: Message }) {
  if (!message.contacts?.length || message.deleted) return null
  return (
    <>
      {message.contacts.map((card, i) => (
        <Card key={`${card.name}-${i}`} card={card} accountId={message.account_id} />
      ))}
    </>
  )
}
