import { useEffect } from 'react'
import type { MailAddress, MailMessage } from '@/api/mail'
import { Avatar } from '@/components/Avatar'
import { messageFolder, personName } from '@/lib/mail'
import { domainOf, faceOf } from '@/lib/mailPeople'
import { withPhotos } from '@/lib/personPhoto'
import { useStore } from '@/store'
import { LogoPicture } from './BoxMark'

const sameAddress = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

interface Props {
  who: MailAddress
  size: number
  /** The mail this is beside. Junk gets no logo: it often says that it is from somebody else. */
  mail?: MailMessage
}

/**
 * Who a mail is from: a photo or logo that Atrium has already, else their photo in Microsoft 365,
 * else the logo of their organisation, else the letters of the name.
 */
export function MailFace({ who, size, mail }: Props) {
  const known = useStore((s) =>
    faceOf(who, withPhotos(s.contacts, s.prefs.personPhotos), s.mail.boxes),
  )
  // The logo of an own mailbox can have another picture for dark themes, as in the list of mailboxes.
  const own = useStore((s) =>
    s.mail.boxes.find((b) => b.logo_dark && b.logo === known && sameAddress(b.email, who.email)),
  )
  // What to ask with: nothing for who has a face already, or for junk.
  const email = useStore((s) => {
    const junk = !!mail && messageFolder(mail, s.mail.folders[mail.mailbox_id])?.role === 'junk'
    const inJunk = !!mail && s.mail.view.role === 'junk'
    return !known && !junk && !inJunk && who.email.includes('@') ? who.email.toLowerCase() : ''
  })
  const photo = useStore((s) => s.mail.photos[email])
  const url = known || photo || undefined
  const domain = useStore((s) => (s.prefs.mailLogos && email && !photo ? domainOf(email) : ''))
  const logo = useStore((s) => s.mail.logos[s.mail.sites[domain] ?? ''])
  useEffect(() => {
    if (email) useStore.getState().askSenderPhoto(email)
  }, [email])
  useEffect(() => {
    if (domain) useStore.getState().askSenderLogo(domain)
  }, [domain])
  const name = personName(who)
  const shown = own ?? (domain ? logo : undefined)
  if (shown?.logo)
    return (
      <span
        className="avatar square sender-logo"
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        <LogoPicture logo={shown.logo} dark={shown.logo_dark} size={size} />
      </span>
    )
  return <Avatar name={name} seed={who.email || name} url={url} size={size} />
}
