import { Copy, PanelRight, PenLine, Search } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { MailAddress, MailMessage } from '@/api/mail'
import { NetworkBadge } from '@/components/NetworkBadge'
import { useNow } from '@/hooks/useNow'
import { personName } from '@/lib/mail'
import { networkInfo } from '@/lib/networks'
import { formatRelative } from '@/lib/time'
import { useStore } from '@/store'
import { copyText } from '../messageActions'
import { Floating } from '../thread-parts/Floating'
import { MailFace } from './MailFace'
import { useChatsWith, useMailPerson } from './person'
import { searchAllMail } from './searchAll'

const MAILS = 3

interface About {
  who: MailAddress
  /** The open mail that the name is in. Not there in a chat or the calendar. */
  mail?: MailMessage
  /** False when the mail server could not confirm that the mail is from this person. */
  verified?: boolean
  /** Shows everything about this person beside the mail. */
  onAbout?: () => void
  /** Closes what the name is in, such as a dialog, before going somewhere else. */
  onLeave?: () => void
}

/** A name or address in a mail. A click shows a card of that person. */
export function PersonButton({
  className = '',
  children,
  ...about
}: About & { className?: string; children: ReactNode }) {
  const [open, setOpen] = useState<HTMLElement | null>(null)
  // Inside an organisation a sender can have only a name.
  if (!about.who.email) return <span className={className}>{children}</span>
  return (
    <>
      <button
        type="button"
        className={`person-link ${className}`}
        aria-haspopup="true"
        aria-expanded={!!open}
        onClick={(e) => setOpen(open ? null : e.currentTarget)}
      >
        {children}
      </button>
      {open && <PersonCard {...about} anchor={open} onClose={() => setOpen(null)} />}
    </>
  )
}

export function PersonCard({
  who,
  mail,
  verified,
  onAbout,
  onLeave,
  anchor,
  onClose,
}: About & { anchor: HTMLElement; onClose: () => void }) {
  const now = useNow()
  const networks = useStore((s) => s.networks)
  const { person } = useMailPerson(who.email)
  const { talks } = useChatsWith(who)
  const { startMail, adoptMail, openMessageMail, openMailLink, openConversation } =
    useStore.getState()
  const mails = person?.messages.filter((m) => m.id !== mail?.id).slice(0, MAILS) ?? []
  /** Everything here goes somewhere else, so the card closes first. */
  const go = (action: () => void) => (): void => {
    onClose()
    onLeave?.()
    action()
  }
  return (
    // Placed again when its mail came in and it grew.
    <Floating
      anchor={{ el: anchor }}
      label={`About ${personName(who)}`}
      className="person-card"
      onClose={onClose}
    >
      <div className="person-card-who">
        <MailFace who={who} size={44} mail={mail} />
        <div>
          <b dir="auto">{personName(who)}</b>
          {who.name && <span>{who.email}</span>}
        </div>
        <button
          type="button"
          className="icon-btn small"
          aria-label="Copy address"
          title="Copy address"
          onClick={() => copyText(who.email)}
        >
          <Copy size={15} />
        </button>
      </div>
      {verified === false && <p className="warn">Your mail server could not confirm this sender</p>}
      <button
        type="button"
        className="btn primary"
        data-autofocus
        // From the mailbox that this mail is in, not the one that was used last.
        onClick={go(() => startMail({ mailboxId: mail?.mailbox_id, to: [who] }))}
      >
        <PenLine size={15} aria-hidden="true" /> New mail
      </button>
      {talks.flatMap((c) =>
        c.chats.map((chat) => (
          <button
            key={chat.id}
            type="button"
            className="menu-item"
            onClick={go(() => openConversation(c.key))}
          >
            <NetworkBadge id={chat.network} size={16} />
            <span className="truncate">{`Chat on ${networkInfo(networks, chat.network).name}`}</span>
          </button>
        )),
      )}
      <button
        type="button"
        className="menu-item"
        onClick={go(() => searchAllMail(`from:${who.email}`))}
      >
        <Search size={15} aria-hidden="true" />
        <span className="truncate">All mail from this person</span>
      </button>
      {onAbout && (
        <button type="button" className="menu-item" onClick={go(onAbout)}>
          <PanelRight size={15} aria-hidden="true" />
          <span className="truncate">About this person</span>
        </button>
      )}
      {mails.length > 0 && (
        <section>
          <h3 className="section-label">Latest mail</h3>
          {mails.map((m) => (
            <button
              key={m.id}
              type="button"
              className="menu-item"
              onClick={go(() => {
                adoptMail([m])
                if (mail) openMessageMail(m.id)
                else openMailLink(`mail:${m.id}`)
              })}
            >
              <span className="truncate">{m.subject || 'No subject'}</span>
              <time className="hint">{formatRelative(m.date, now)}</time>
            </button>
          ))}
        </section>
      )}
    </Floating>
  )
}
