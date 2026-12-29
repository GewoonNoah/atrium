import { Ban, Eye, EyeOff, FoldVertical, Info, RotateCw, UnfoldVertical } from 'lucide-react'
import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import type { Message } from '@/api/types'
import { displayName } from '@/lib/files'
import { plainText, richText } from '@/lib/richtext'
import { showsDeleted } from '@/lib/shownDeleted'
import { useStore } from '@/store'
import { AttachmentList, LocationCard } from './Attachments'
import { ContactCards } from './Contacts'

/**
 * What was read before, for rows that come back while you scroll. It goes with the message itself,
 * so nothing of it stays once the chat is gone from memory.
 */
const read = new WeakMap<Message, Message>()

/** In place of a deleted message. What it said opens right here, for this one or for all of them. */
export function DeletedMessage({ message, several }: { message: Message; several: boolean }) {
  const all = useStore((s) => s.shownDeleted.all)
  const open = useStore((s) => !!message.kept && showsDeleted(s.shownDeleted, message.id))
  const { toggleDeleted, showAllDeleted, openDialog } = useStore.getState()
  return (
    <>
      <span className="deleted-line">
        <Ban size={13} aria-hidden="true" /> Message deleted
        {message.kept && (
          <button
            type="button"
            className="show-deleted"
            aria-label={open ? 'Hide the deleted message' : 'Show the deleted message'}
            aria-expanded={open}
            onClick={() => toggleDeleted(message.id)}
          >
            {open ? <EyeOff size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
            {open ? 'Hide' : 'Show'}
          </button>
        )}
        {message.kept && several && (
          <button
            type="button"
            className="show-deleted"
            aria-label={all ? 'Hide all deleted messages' : 'Show all deleted messages'}
            onClick={() => showAllDeleted(!all)}
          >
            {all ? (
              <FoldVertical size={13} aria-hidden="true" />
            ) : (
              <UnfoldVertical size={13} aria-hidden="true" />
            )}
            {all ? 'Hide all' : 'Show all'}
          </button>
        )}
        {open && (
          <button
            type="button"
            className="show-deleted icon"
            aria-label="Details"
            title="Details"
            aria-haspopup="dialog"
            onClick={() => openDialog({ type: 'deleted', message })}
          >
            <Info size={13} aria-hidden="true" />
          </button>
        )}
      </span>
      {open && <Kept message={message} />}
    </>
  )
}

function Kept({ message }: { message: Message }) {
  const [, redraw] = useState(0)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (read.has(message)) return
    let live = true
    setFailed(false)
    getClient()
      .deletedMessage(message.id)
      .then((found) => {
        read.set(message, found)
        if (live) redraw((n) => n + 1)
      })
      .catch(() => live && setFailed(true))
    return () => {
      live = false
    }
  }, [message, attempt])

  const was = read.get(message)
  if (was) return <KeptContent message={was} />
  if (!failed) return <span className="spinner" role="status" aria-label="Loading" />
  return (
    <span className="deleted-line" role="alert">
      Could not load this message.
      <button type="button" className="show-deleted" onClick={() => setAttempt((n) => n + 1)}>
        <RotateCw size={13} aria-hidden="true" /> Try again
      </button>
    </span>
  )
}

/** What a deleted or view-once message said, with its files. */
export function KeptContent({ message: m }: { message: Message }) {
  // A file that was not here yet cannot be fetched anymore: the network deleted it too.
  const files = m.attachments.filter((a) => !a.state)
  const shown = m.poll || m.location || m.contacts?.length ? '' : m.text
  return (
    <div className="dlg-kept">
      <AttachmentList message={{ ...m, attachments: files }} open={false} />
      {files.length < m.attachments.length && (
        <p className="dlg-meta">A file in this message was not on this computer.</p>
      )}
      <ContactCards message={{ ...m, deleted: false }} />
      {m.location && <LocationCard location={m.location} />}
      {m.poll && (
        <>
          <p>{plainText(m.poll.question)}</p>
          <ul>
            {m.poll.options.map((o) => (
              <li key={o.id}>{plainText(o.text)}</li>
            ))}
          </ul>
        </>
      )}
      {shown && (
        <div className="msg-text">
          {m.html ? richText(displayName(m.html)) : plainText(displayName(shown))}
        </div>
      )}
    </div>
  )
}
