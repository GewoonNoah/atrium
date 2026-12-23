import { Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import type { Edit, Message } from '@/api/types'
import { displayName } from '@/lib/files'
import { plainText, richText } from '@/lib/richtext'
import { formatClock, formatDayLabel } from '@/lib/time'
import { useStore } from '@/store'
import { AttachmentList, LocationCard } from '../thread-parts/Attachments'
import { ContactCards } from '../thread-parts/Contacts'
import { closeDialog, errorMessage, Loading, Modal } from './kit'
import { EarlierVersions } from './ListDialogs'

/** What a deleted or view-once message said, with the versions from before it was edited. */
export function DeletedDialog({ message }: { message: Message }) {
  const [found, setFound] = useState<{ was: Message; edits: Edit[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let live = true
    setError(null)
    Promise.all([getClient().deletedMessage(message.id), getClient().edits(message.id)])
      .then(([was, edits]) => live && setFound({ was, edits }))
      .catch((e: unknown) => live && setError(errorMessage(e, 'Could not load this message.')))
    return () => {
      live = false
    }
  }, [message.id, attempt])

  const forget = (): void =>
    useStore.getState().openDialog({
      type: 'confirm',
      title: 'Delete what is kept of this message?',
      text: 'The message and its earlier versions disappear from Atrium. This cannot be undone.',
      action: 'Delete',
      danger: true,
      run: () => getClient().forgetDeleted(message.id),
    })

  const now = Date.now()
  const title = message.deleted ? 'Deleted message' : 'View-once message'
  const at = found?.was.deleted_at ?? now
  return (
    <Modal
      label={title}
      title={title}
      sub="Only you can see this. Atrium kept it on your side, encrypted."
      width={460}
      onClose={closeDialog}
      onSubmit={closeDialog}
      error={error}
      foot={
        <>
          {found && (
            <span className="dlg-extra">
              <button type="button" className="btn" onClick={forget}>
                <Trash2 size={15} aria-hidden="true" /> Delete for good
              </button>
            </span>
          )}
          {error && (
            <button type="button" className="btn" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
          )}
          <button type="submit" className="btn primary" data-autofocus="">
            Done
          </button>
        </>
      }
    >
      {!found && !error && <Loading />}
      {found && (
        <ol className="dlg-versions">
          <li className="current">
            <span className="dlg-meta">
              {message.deleted
                ? `Deleted ${formatDayLabel(at, now)} at ${formatClock(at)}`
                : `Kept ${formatDayLabel(at, now)} at ${formatClock(at)}`}
            </span>
            <Content message={found.was} />
          </li>
          <EarlierVersions list={found.edits} />
        </ol>
      )}
    </Modal>
  )
}

function Content({ message: m }: { message: Message }) {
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
          <p>{m.poll.question}</p>
          <ul>
            {m.poll.options.map((o) => (
              <li key={o.id}>{o.text}</li>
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
