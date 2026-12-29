import { ChevronRight, Paperclip } from 'lucide-react'
import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import type { MailAddress, MailPart } from '@/api/mail'
import { useNow } from '@/hooks/useNow'
import { formatAddress, personName } from '@/lib/mail'
import { plainText } from '@/lib/richtext'
import { formatRelative } from '@/lib/time'
import { useStore } from '@/store'
import { ownText } from '@/lib/mailText'
import { MailFace } from './MailFace'
import { MailFrame } from './MailFrame'
import { PersonButton } from './PersonCard'

/** The other mails of the conversation, the oldest first. Empty while they are not known. */
export function useConversation(id: string, ready: boolean): MailPart[] {
  const version = useStore((s) => s.mail.version)
  const [parts, setParts] = useState<MailPart[]>([])
  useEffect(() => {
    if (!ready) return
    let live = true
    getClient()
      .mail.conversation(id)
      .then(
        (list) => live && setParts(list),
        () => undefined,
      )
    return () => {
      live = false
    }
  }, [id, ready, version])
  return parts
}

/** So many of the newest stay in sight; the ones before them are one line. */
const SHOWN = 2

export function Conversation({
  id,
  parts,
  onAbout,
}: {
  id: string
  parts: MailPart[]
  onAbout: (who: MailAddress) => void
}) {
  const [all, setAll] = useState(false)
  const at = parts.findIndex((p) => p.id === id)
  const before = at < 0 ? [] : parts.slice(0, at)
  const after = at < 0 ? [] : parts.slice(at + 1)
  if (before.length + after.length === 0) return null
  const hidden = all ? 0 : Math.max(0, before.length - SHOWN)
  const newest = after.at(-1)
  return (
    <div className="mail-talk" role="group" aria-label="Earlier in this conversation">
      {hidden > 0 && (
        <button className="mail-talk-more" onClick={() => setAll(true)}>
          {hidden === 1 ? '1 older mail' : `${hidden} older mails`}
        </button>
      )}
      {before.slice(hidden).map((p) => (
        <Part key={p.id} p={p} onAbout={onAbout} />
      ))}
      {newest && (
        <button
          className="mail-talk-more new"
          onClick={() => {
            useStore.getState().adoptMail([newest])
            useStore.getState().openMessageMail(newest.id)
          }}
        >
          {newest.mine
            ? 'You answered this. Open your answer'
            : after.length === 1
              ? 'There is a newer mail in this conversation'
              : `There are ${after.length} newer mails in this conversation`}
        </button>
      )}
    </div>
  )
}

function Part({ p, onAbout }: { p: MailPart; onAbout: (who: MailAddress) => void }) {
  const now = useNow()
  const [open, setOpen] = useState(false)
  const body = useStore((s) => s.mail.bodies[p.id])
  const problem = useStore((s) => s.mail.problems[p.id])
  const images = useStore((s) => s.prefs.mailImages) && !body?.junk
  const { loadMailBody, adoptMail, openMessageMail } = useStore.getState()
  const name = p.mine ? 'You' : personName(p.from)
  return (
    <div className={`mail-talk-part${open ? ' open' : ''}`}>
      <button
        aria-expanded={open}
        onClick={() => {
          setOpen(!open)
          if (!open) void loadMailBody(p.id, true)
        }}
      >
        <MailFace who={p.from} size={22} mail={p} />
        <b className="truncate">{name}</b>
        <span className="truncate">{open ? '' : p.snippet}</span>
        {p.has_files && <Paperclip size={12} aria-label="Has files" />}
        <time>{formatRelative(p.date, now)}</time>
        <ChevronRight size={14} className={open ? 'open' : undefined} aria-hidden="true" />
      </button>
      {open && (
        <div className={`mail-talk-text${body?.has_html ? ' formatted' : ''}`}>
          <p className="mail-talk-from">
            <PersonButton who={p.from} mail={p} onAbout={() => onAbout(p.from)}>
              <bdi>{formatAddress(p.from)}</bdi>
            </PersonButton>
          </p>
          {body?.has_html ? (
            // As its sender made it, like the open mail. A new frame for every address.
            <MailFrame
              key={`${images} ${body.date}`}
              id={p.id}
              title={body.subject || 'Mail'}
              images={images}
            />
          ) : body ? (
            <div dir="auto">{plainText(ownText(body.text ?? '') || 'No text')}</div>
          ) : (
            <p role="status">{problem ?? 'Opening…'}</p>
          )}
          <button
            className="link-btn"
            onClick={() => {
              adoptMail([p])
              openMessageMail(p.id)
            }}
          >
            Open this mail
          </button>
        </div>
      )}
    </div>
  )
}
