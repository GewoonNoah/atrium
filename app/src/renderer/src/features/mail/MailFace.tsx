import { useEffect } from 'react'
import type { MailAddress, MailMessage } from '@/api/mail'
import { Avatar } from '@/components/Avatar'
import { messageFolder, personName } from '@/lib/mail'
import { domainOf, faceOf } from '@/lib/mailPeople'
import { useStore } from '@/store'
import { LogoPicture } from './BoxMark'

interface Props {
  who: MailAddress
  size: number
  /** The mail this is beside. Junk gets no logo: it often says that it is from somebody else. */
  mail?: MailMessage
}

/**
 * Who a mail is from: a photo or logo that Atrium has already, else the logo of their organisation,
 * else the letters of the name.
 */
export function MailFace({ who, size, mail }: Props) {
  const url = useStore((s) => faceOf(who, s.contacts, s.mail.boxes))
  const domain = useStore((s) => {
    const junk = !!mail && messageFolder(mail, s.mail.folders[mail.mailbox_id])?.role === 'junk'
    const inJunk = !!mail && s.mail.view.role === 'junk'
    return s.prefs.mailLogos && !url && !junk && !inJunk && who.email.includes('@')
      ? domainOf(who.email)
      : ''
  })
  const logo = useStore((s) => s.mail.logos[s.mail.sites[domain] ?? ''])
  useEffect(() => {
    if (domain) useStore.getState().askSenderLogo(domain)
  }, [domain])
  const name = personName(who)
  if (domain && logo)
    return (
      <span
        className="avatar square sender-logo"
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        <LogoPicture logo={logo.logo} dark={logo.logo_dark} size={size} />
      </span>
    )
  return <Avatar name={name} seed={who.email || name} url={url} size={size} />
}
