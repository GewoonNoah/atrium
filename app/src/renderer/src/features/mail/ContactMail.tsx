import { PenLine } from 'lucide-react'
import { useMemo } from 'react'
import type { MailFile } from '@/api/mail'
import type { Contact } from '@/api/types'
import { useNow } from '@/hooks/useNow'
import { emailsOf } from '@/lib/mailPeople'
import { formatFileSize, formatRelative } from '@/lib/time'
import { useStore } from '@/store'
import { openMailFile } from './openFile'
import { useMailPerson } from './person'
import { searchAllMail } from './searchAll'

const MAILS = 4
const FILES = 3

/** The mail with somebody, in the details of their chat. */
export function ContactMail({ contact }: { contact: Contact }) {
  const mail = useStore((s) => s.mail.boxes.length > 0)
  const emails = useMemo(() => emailsOf(contact), [contact])
  if (!mail || emails.length === 0) return null
  return (
    <section>
      <h3 className="section-label">Mail</h3>
      {emails.map((email) => (
        <WithAddress key={email} name={contact.display_name} email={email} />
      ))}
    </section>
  )
}

function WithAddress({ name, email }: { name: string; email: string }) {
  const now = useNow()
  const { person } = useMailPerson(email)
  const { startMail, openMailLink } = useStore.getState()
  const mails = person?.messages ?? []
  return (
    <div className="contact-mail">
      <div className="contact-mail-head">
        <span className="truncate">
          <bdi>{email}</bdi>
        </span>
        <button type="button" className="btn" onClick={() => startMail({ to: [{ name, email }] })}>
          <PenLine size={14} aria-hidden="true" /> New mail
        </button>
      </div>
      {mails.slice(0, MAILS).map((m) => (
        <button
          key={m.id}
          type="button"
          className="mail-sender-row"
          onClick={() => {
            useStore.getState().adoptMail([m])
            openMailLink(`mail:${m.id}`)
          }}
        >
          <span className="truncate">{m.subject || 'No subject'}</span>
          <time>{formatRelative(m.date, now)}</time>
        </button>
      ))}
      {person?.files.slice(0, FILES).map((f) => (
        <FileRow key={`${f.message_id} ${f.part}`} f={f} />
      ))}
      {mails.length > 0 && (
        <button type="button" className="link-btn" onClick={() => searchAllMail(`from:${email}`)}>
          All mail from this person
        </button>
      )}
    </div>
  )
}

function FileRow({ f }: { f: MailFile }) {
  return (
    <button
      type="button"
      className="mail-sender-row"
      title={f.subject}
      onClick={() => void openMailFile(f.message_id, f)}
    >
      <span className="truncate">{f.name}</span>
      <time>{formatFileSize(f.size)}</time>
    </button>
  )
}
