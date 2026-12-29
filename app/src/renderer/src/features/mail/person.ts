import { useEffect, useMemo, useState } from 'react'
import { getClient } from '@/api/session'
import type { MailAddress, MailPerson } from '@/api/mail'
import type { Contact } from '@/api/types'
import { useAllConversations } from '@/hooks/useConversations'
import { contactsOf, linkPerson, sameNameContacts } from '@/lib/mailPeople'
import { useStore } from '@/store'

/** The mail with somebody on this computer. Null while it is not known. */
export function useMailPerson(email: string): { person: MailPerson | null; failed: boolean } {
  const [person, setPerson] = useState<MailPerson | null>(null)
  const [failed, setFailed] = useState(false)
  const version = useStore((s) => s.mail.version)
  useEffect(() => {
    let live = true
    getClient()
      .mail.person(email)
      .then(
        (p) => live && setPerson(p),
        () => live && setFailed(true),
      )
    return () => {
      live = false
    }
  }, [email, version])
  return { person, failed }
}

/** The chats with the person of an address, and contacts who could be the same person. */
export function useChatsWith(who: MailAddress) {
  const contacts = useStore((s) => s.contacts)
  const all = useAllConversations()
  const [linked, setLinked] = useState(0)
  const list = useMemo<Contact[]>(() => Object.values(contacts), [contacts])
  const known = useMemo(
    () => contactsOf(who.email, list),
    // The link is kept outside React; making one counts up.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [who.email, list, linked],
  )
  // A name says little: anyone can write any name in a mail. So these ask.
  const maybe = useMemo(
    () =>
      sameNameContacts(who.name, list).filter(
        (c) => !known.includes(c) && all.some((talk) => talk.contactId === c.id),
      ),
    [known, who.name, list, all],
  )
  const ids = new Set(known.map((c) => c.id))
  const talks = all.filter((c) => c.contactId && ids.has(c.contactId))
  const link = (contact: string | null): void => {
    linkPerson(who.email, contact)
    setLinked((n) => n + 1)
    // The faces in the lists look again.
    useStore.setState({})
  }
  return { talks, maybe, link }
}
