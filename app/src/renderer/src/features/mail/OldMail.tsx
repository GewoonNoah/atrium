import { ChevronRight } from 'lucide-react'
import { useEffect, useState } from 'react'
import { personName } from '@/lib/mail'
import { plainText } from '@/lib/richtext'
import { useStore } from '@/store'
import { mailWhen } from './compose'
import { MailFrame } from './MailFrame'

/**
 * The mail that is answered or forwarded, below the text. In a web mailbox the page puts it under the
 * answer by itself, so here it is only to read.
 */
export function OldMail({ id }: { id: string }) {
  const [open, setOpen] = useState(true)
  const body = useStore((s) => s.mail.bodies[id])
  const problem = useStore((s) => s.mail.problems[id])
  const images = useStore((s) => s.prefs.mailImages) && !body?.junk
  useEffect(() => {
    if (open) void useStore.getState().loadMailBody(id, true)
  }, [id, open])
  return (
    <div className={`mail-old${open ? ' open' : ''}`}>
      <button className="mail-old-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={14} className={open ? 'open' : undefined} aria-hidden="true" />
        {body ? (
          <>
            <b className="truncate" dir="auto">
              {personName(body.from)}
            </b>
            <time dateTime={new Date(body.date).toISOString()}>{mailWhen(body.date)}</time>
          </>
        ) : (
          <span>Earlier mail</span>
        )}
      </button>
      {open &&
        (body?.has_html ? (
          <MailFrame
            key={`${images} ${body.date}`}
            id={id}
            title={body.subject || 'Mail'}
            images={images}
          />
        ) : body ? (
          <div className="mail-text scroll" tabIndex={0} dir="auto">
            {plainText(body.text ?? '')}
          </div>
        ) : (
          <p className="mail-old-wait" role="status">
            {problem ?? 'Opening…'}
          </p>
        ))}
    </div>
  )
}
