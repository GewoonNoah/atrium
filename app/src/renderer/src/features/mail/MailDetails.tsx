import { Copy } from 'lucide-react'
import { useMemo } from 'react'
import type { MailBody, MailMessage } from '@/api/mail'
import { detailsIn } from '@/lib/facts'
import { ownText } from '@/lib/mailText'
import { copyText } from '../messageActions'

const MOST = 4
const LENGTH = 20_000

/**
 * The phone numbers, accounts and IP addresses in a mail with a layout, to copy with one click. In a
 * mail without one they are links in the text itself.
 */
export function MailDetails({ m, body }: { m: MailMessage; body: MailBody }) {
  const found = useMemo(
    () => detailsIn(ownText(body.text ?? '').slice(0, LENGTH), m.date).slice(0, MOST),
    [body.text, m.date],
  )
  if (found.length === 0) return null
  return (
    <div className="mail-quiet mail-moments">
      <Copy size={13} aria-hidden="true" />
      <span>Copy from this mail</span>
      {found.map((value) => (
        <button
          key={value}
          type="button"
          className="link-btn"
          title="Click to copy"
          onClick={() => copyText(value)}
        >
          <bdi>{value}</bdi>
        </button>
      ))}
    </div>
  )
}
