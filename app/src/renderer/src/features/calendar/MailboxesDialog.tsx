import { Check, Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { CalendarMailbox } from '@/api/calendar'
import { getClient } from '@/api/session'
import { useStore } from '@/store'
import { closeDialog, Empty, errorMessage, Loading, Modal } from '../dialogs/kit'

/** The mailboxes of Calendar by Infaris, to add here without typing the address again. */
export function MailboxesDialog({ accountId }: { accountId: string }) {
  const [list, setList] = useState<CalendarMailbox[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const boxes = useStore((s) => s.mail.boxes)
  useEffect(() => {
    let gone = false
    getClient()
      .calendar.mailboxes(accountId)
      .then((l) => !gone && setList(l))
      .catch((e: unknown) => !gone && setError(errorMessage(e)))
    return () => {
      gone = true
    }
  }, [accountId])
  const known = new Set(boxes.map((b) => b.email.toLowerCase()))
  return (
    <Modal
      label="Mailboxes from Calendar"
      title="Mailboxes from Calendar"
      sub="These are in Calendar by Infaris too. Atrium fills in the address. You sign in once or type the password, because Calendar does not give passwords away."
      width={480}
      onClose={closeDialog}
      error={error}
      foot={
        <button type="button" className="btn primary" onClick={closeDialog}>
          Done
        </button>
      }
    >
      {!list && !error && <Loading />}
      {list?.length === 0 && <Empty>There are no mailboxes in Calendar.</Empty>}
      {list && list.length > 0 && (
        <ul className="cal-boxes">
          {list.map((b) => (
            <li key={b.email}>
              <span className="srow-text">
                <b className="truncate">
                  <bdi>{b.name || b.email}</bdi>
                </b>
                {b.name && b.name !== b.email && <span className="truncate">{b.email}</span>}
              </span>
              {known.has(b.email.toLowerCase()) ? (
                <span className="dlg-meta">
                  <Check size={14} aria-hidden="true" /> In Atrium
                </span>
              ) : (
                <button
                  type="button"
                  className="btn"
                  aria-label={`Add ${b.email}`}
                  onClick={() =>
                    useStore.getState().openDialog({ type: 'mail-add', email: b.email })
                  }
                >
                  <Plus size={15} aria-hidden="true" /> Add
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}
