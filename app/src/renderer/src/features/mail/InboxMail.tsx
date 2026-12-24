import { useStore } from '@/store'
import { Composer } from './Composer'
import { Reader } from './Reader'

/** The mail that was opened from the inbox, or the answer to it, in the place of a chat. */
export function InboxMail() {
  const openId = useStore((s) => s.mail.openId)
  const composing = useStore((s) => s.mail.composing)
  return (
    <main className="mail reading beside">
      {composing ? (
        <Composer key={composing} id={composing} />
      ) : (
        openId && <Reader key={openId} id={openId} />
      )}
    </main>
  )
}
