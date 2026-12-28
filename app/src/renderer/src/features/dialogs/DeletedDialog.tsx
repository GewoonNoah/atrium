import { Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import type { Edit, Message } from '@/api/types'
import { formatClock, formatDayLabel } from '@/lib/time'
import { useStore } from '@/store'
import { KeptContent } from '../thread-parts/Deleted'
import { closeDialog, errorMessage, Loading, Modal } from './kit'
import { Versions } from './Versions'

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
      width={found?.edits.length ? 760 : 460}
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
        <>
          <section className="dlg-was">
            <span className="dlg-meta">
              {message.deleted
                ? `Deleted ${formatDayLabel(at, now)} at ${formatClock(at)}`
                : `Kept ${formatDayLabel(at, now)} at ${formatClock(at)}`}
            </span>
            <KeptContent message={found.was} />
          </section>
          {found.edits.length > 0 && <Versions edits={found.edits} text={found.was.text} />}
        </>
      )}
    </Modal>
  )
}
