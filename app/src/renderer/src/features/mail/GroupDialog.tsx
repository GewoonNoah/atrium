import { useState } from 'react'
import { groupNames } from '@/lib/mailGroups'
import { useStore } from '@/store'
import { useFolders } from '@/store/mailFolders'
import { Buttons, closeDialog, Modal, useAction } from '../dialogs/kit'
import { BoxMark } from './BoxMark'

interface Props {
  /** The group to change; without it a new one. */
  group?: string
  /** The mailbox that a new group starts with. */
  mailbox?: string
}

/** The closed sections are kept by mailbox; a group has its name with this before it. */
export const groupFold = (group: string): string => `group:${group}`

/** Puts mailboxes in a group, or with an empty name in none. */
export async function putInGroup(ids: readonly string[], group: string): Promise<void> {
  const { patchMailbox } = useStore.getState()
  // One by one: each answer changes the list.
  for (const id of ids) await patchMailbox(id, { group })
}

/** Makes a group of mailboxes, or changes its name and what is in it. */
export function GroupDialog({ group, mailbox }: Props) {
  const boxes = useStore((s) => s.mail.boxes)
  const [name, setName] = useState(group ?? '')
  const [chosen, setChosen] = useState<readonly string[]>(() =>
    boxes.filter((b) => (group ? b.group === group : b.id === mailbox)).map((b) => b.id),
  )
  const { busy, error, run } = useAction()
  const title = group ? 'Edit group' : 'New group'
  const save = (ids: readonly string[]): void =>
    void run(async () => {
      const to = name.trim()
      const now = useStore.getState().mail.boxes
      if (ids.length > 0 && to !== group && groupNames(now).includes(to))
        throw new Error('There is already a group with this name.')
      await putInGroup(
        now.filter((b) => ids.includes(b.id) && b.group !== to).map((b) => b.id),
        to,
      )
      if (group)
        await putInGroup(
          now.filter((b) => b.group === group && !ids.includes(b.id)).map((b) => b.id),
          '',
        )
      const { folded, toggleFold } = useFolders.getState()
      // What was closed under the old name does not close a later group with it.
      if (group && (to !== group || ids.length === 0) && folded.includes(groupFold(group)))
        toggleFold(groupFold(group))
      closeDialog()
    }, 'Could not save this. Try again.')

  return (
    <Modal
      label={title}
      title={title}
      sub="Only you see it. Your mail stays where it is."
      width={420}
      onClose={closeDialog}
      onSubmit={() => save(chosen)}
      busy={busy}
      error={error}
      foot={
        <Buttons
          onClose={closeDialog}
          label={group ? 'Save' : 'Make group'}
          busy={busy}
          busyLabel="One moment…"
          disabled={!name.trim() || chosen.length === 0}
          extra={
            group && (
              <button type="button" className="btn" disabled={busy} onClick={() => save([])}>
                Ungroup
              </button>
            )
          }
        />
      }
    >
      <label className="mail-form-field">
        <span className="dlg-label">Name</span>
        <input
          className="input"
          data-autofocus
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <div className="mail-form-field" role="group" aria-label="Mailboxes">
        <span className="dlg-label">Mailboxes</span>
        {boxes.map((box) => (
          <label key={box.id} className="dlg-check mail-group-pick">
            <input
              type="checkbox"
              checked={chosen.includes(box.id)}
              onChange={(e) =>
                setChosen(
                  e.target.checked ? [...chosen, box.id] : chosen.filter((id) => id !== box.id),
                )
              }
            />
            <BoxMark box={box} />
            <bdi className="truncate">{box.name}</bdi>
            {box.group && box.group !== group && (
              <span className="dlg-meta truncate">{box.group}</span>
            )}
          </label>
        ))}
      </div>
    </Modal>
  )
}
