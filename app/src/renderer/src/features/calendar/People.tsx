import { Check, CircleHelp, Mail, MessageCircle, X } from 'lucide-react'
import { useMemo } from 'react'
import type { CalendarPerson } from '@/api/calendar'
import { useAllConversations } from '@/hooks/useConversations'
import { isOwn } from '@/lib/eventPeople'
import { contactsOf } from '@/lib/mailPeople'
import { personName } from '@/lib/mail'
import { useStore } from '@/store'
import { closeDialog } from '../dialogs/kit'
import { MailFace } from '../mail/MailFace'
import { PersonButton } from '../mail/PersonCard'

const SAID = {
  yes: { label: 'Says yes', icon: Check },
  maybe: { label: 'Says maybe', icon: CircleHelp },
  no: { label: 'Says no', icon: X },
}

const about = (p: CalendarPerson): string => {
  if (p.organizer) return 'Organiser'
  if (p.room) return 'Room'
  return p.optional ? 'Optional' : ''
}

/** Who is invited, what they said, and the way to them in your chats and mail. */
export function People({ people, own }: { people: CalendarPerson[]; own: ReadonlySet<string> }) {
  const contacts = useStore((s) => s.contacts)
  const mail = useStore((s) => s.mail.boxes.length > 0)
  const all = useAllConversations()
  const list = useMemo(() => Object.values(contacts), [contacts])
  const { openConversation, startMail } = useStore.getState()
  return (
    <ul className="cal-people">
      {people.map((p, i) => {
        const who = { name: p.name, email: p.email ?? '' }
        const me = isOwn(own, p.email)
        const name = p.name || p.email || ''
        const known = p.email && !me ? contactsOf(p.email, list).map((c) => c.id) : []
        const talk = all.find((c) => c.contactId && known.includes(c.contactId))
        const said = p.answer && SAID[p.answer]
        const sub = [about(p), said ? said.label : ''].filter(Boolean).join(' · ')
        return (
          <li key={p.email || i}>
            <span className="cal-face">
              <MailFace who={who} size={30} />
              {said && (
                <i className={p.answer} aria-hidden="true">
                  <said.icon size={9} strokeWidth={3.5} />
                </i>
              )}
            </span>
            <span className="cal-person" title={p.email}>
              <span className="truncate">
                {mail && !me && !p.room && p.email ? (
                  <PersonButton who={who} onLeave={closeDialog}>
                    <bdi>{personName(who)}</bdi>
                  </PersonButton>
                ) : (
                  <bdi>{me ? 'You' : p.name ? personName(who) : name}</bdi>
                )}
              </span>
              {sub && <small className="truncate">{sub}</small>}
            </span>
            {talk && (
              <button
                type="button"
                className="icon-btn small"
                aria-label={`Open the chat with ${name}`}
                title="Open the chat"
                onClick={() => {
                  closeDialog()
                  openConversation(talk.key)
                }}
              >
                <MessageCircle size={16} aria-hidden="true" />
              </button>
            )}
            {mail && !me && !p.room && p.email && (
              <button
                type="button"
                className="icon-btn small"
                aria-label={`Mail ${name}`}
                title="New mail"
                onClick={() => {
                  closeDialog()
                  startMail({ to: [who] })
                }}
              >
                <Mail size={16} aria-hidden="true" />
              </button>
            )}
          </li>
        )
      })}
    </ul>
  )
}
