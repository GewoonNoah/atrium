import { BadgeCheck, MessageCircle, PenLine, UserCheck, X } from 'lucide-react'
import { useState } from 'react'
import type { MailAddress, MailFile } from '@/api/mail'
import type { NetworkID } from '@/api/types'
import { NetworkBadge } from '@/components/NetworkBadge'
import { useNarrow } from '@/hooks/useNarrow'
import { useNow } from '@/hooks/useNow'
import { isLinked } from '@/lib/mailPeople'
import { personName } from '@/lib/mail'
import { networkInfo } from '@/lib/networks'
import { formatFileSize, formatRelative } from '@/lib/time'
import { useStore } from '@/store'
import { Sheet } from '../Sheet'
import { openMailFile } from './openFile'
import { MailFace } from './MailFace'
import { useChatsWith, useMailPerson } from './person'

const FILES = 5
const MAILS = 6

const since = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })

/** Everything about the sender of the open mail, beside it or over it in a narrow window. */
export function Sender({
  who,
  verified,
  current,
  onClose,
}: {
  who: MailAddress
  verified?: boolean
  current: string
  onClose: () => void
}) {
  const narrow = useNarrow()
  const panel = <Panel who={who} verified={verified} current={current} onClose={onClose} />
  if (!narrow) return panel
  return (
    <Sheet label="About the sender" onClose={onClose}>
      {panel}
    </Sheet>
  )
}

function Panel({
  who,
  verified,
  current,
  onClose,
}: {
  who: MailAddress
  verified?: boolean
  current: string
  onClose: () => void
}) {
  const now = useNow()
  const { person, failed } = useMailPerson(who.email)
  const mail = useStore((s) => s.mail.messages[current])
  const { startMail, adoptMail, openMessageMail } = useStore.getState()
  const name = personName(who)
  const others = person?.messages.filter((m) => m.id !== current).slice(0, MAILS) ?? []
  return (
    <aside className="mail-sender scroll" aria-label="About the sender">
      <button
        className="icon-btn small mail-sender-close"
        aria-label="Close"
        title="Close (I)"
        onClick={onClose}
      >
        <X size={16} />
      </button>
      <div className="mail-sender-who">
        <MailFace who={who} size={56} mail={mail} />
        <h2 dir="auto">{name}</h2>
        <span className="mail-sender-email">{who.email}</span>
        {verified && (
          <span className="mail-sender-ok">
            <BadgeCheck size={14} aria-hidden="true" /> Your mail server confirmed this sender
          </span>
        )}
        {verified === false && (
          <span className="warn">Your mail server could not confirm this sender</span>
        )}
        <button
          className="btn"
          onClick={() => startMail({ mailboxId: mail?.mailbox_id, to: [who] })}
        >
          <PenLine size={15} aria-hidden="true" /> New mail
        </button>
      </div>
      <Chats who={who} />
      {person && (
        <dl className="mail-sender-counts">
          <div>
            <dt>From them</dt>
            <dd>{person.received}</dd>
          </div>
          <div>
            <dt>From you</dt>
            <dd>{person.sent}</dd>
          </div>
          <div>
            <dt>Unread</dt>
            <dd>{person.unread}</dd>
          </div>
        </dl>
      )}
      {!!person?.first && (
        <p className="mail-sender-since">{`The first mail here is of ${since.format(person.first)}.`}</p>
      )}
      {!!person?.files.length && <Files files={person.files} />}
      {others.length > 0 && (
        <section>
          <h3 className="section-label">Other mail</h3>
          {others.map((m) => (
            <button
              key={m.id}
              className="mail-sender-row"
              onClick={() => {
                adoptMail([m])
                openMessageMail(m.id)
              }}
            >
              <span className="truncate">{m.subject || 'No subject'}</span>
              <time>{formatRelative(m.date, now)}</time>
            </button>
          ))}
        </section>
      )}
      {!person && !failed && <span className="spinner" role="status" aria-label="Loading" />}
    </aside>
  )
}

function Files({ files }: { files: MailFile[] }) {
  const [all, setAll] = useState(false)
  return (
    <section>
      <h3 className="section-label">Files</h3>
      {files.slice(0, all ? undefined : FILES).map((f) => (
        <button
          key={`${f.message_id} ${f.part}`}
          className="mail-sender-row"
          title={f.subject}
          onClick={() => void openMailFile(f.message_id, f)}
        >
          <span className="truncate">{f.name}</span>
          <time>{formatFileSize(f.size)}</time>
        </button>
      ))}
      {!all && files.length > FILES && (
        <button className="link-btn" onClick={() => setAll(true)}>
          {`All ${files.length} files`}
        </button>
      )}
    </section>
  )
}

/** The chats with the same person, to answer there instead. */
function Chats({ who }: { who: MailAddress }) {
  const networks = useStore((s) => s.networks)
  const { talks, maybe, link } = useChatsWith(who)
  const { openConversation } = useStore.getState()
  const net = (id: NetworkID): string => networkInfo(networks, id).name
  if (talks.length === 0 && maybe.length === 0) return null
  return (
    <section>
      <h3 className="section-label">Chats</h3>
      {talks.flatMap((c) =>
        c.chats.map((chat) => (
          <button
            key={chat.id}
            className="mail-sender-row chat"
            onClick={() => openConversation(c.key)}
          >
            <NetworkBadge id={chat.network} size={20} />
            <span className="truncate">{`Answer on ${net(chat.network)}`}</span>
            <MessageCircle size={14} aria-hidden="true" />
          </button>
        )),
      )}
      {maybe.length > 0 && (
        <div className="mail-sender-link">
          <p>You have chats with somebody of this name. Is it the same person?</p>
          {maybe.map((c) => (
            <button key={c.id} className="btn" onClick={() => link(c.id)}>
              <UserCheck size={15} aria-hidden="true" />
              {`Yes, on ${[...new Set(c.identities.map((i) => net(i.network)))].join(', ')}`}
            </button>
          ))}
        </div>
      )}
      {isLinked(who.email) && (
        <button className="link-btn" onClick={() => link(null)}>
          Not the same person
        </button>
      )}
    </section>
  )
}
