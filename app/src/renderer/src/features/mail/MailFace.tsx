import type { MailAddress } from '@/api/mail'
import { Avatar } from '@/components/Avatar'
import { personName } from '@/lib/mail'
import { faceOf } from '@/lib/mailPeople'
import { useStore } from '@/store'

/** Who a mail is from: a photo or logo that Atrium has already, else the letters of the name. */
export function MailFace({ who, size }: { who: MailAddress; size: number }) {
  const url = useStore((s) => faceOf(who, s.contacts, s.mail.boxes))
  const name = personName(who)
  return <Avatar name={name} seed={who.email || name} url={url} size={size} />
}
