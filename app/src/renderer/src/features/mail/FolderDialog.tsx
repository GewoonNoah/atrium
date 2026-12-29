import { useEffect, useMemo, useState } from 'react'
import { getClient } from '@/api/session'
import { allFolders, folderTree } from '@/lib/mailFolders'
import { useStore } from '@/store'
import { useFolders } from '@/store/mailFolders'
import { Buttons, closeDialog, Modal, useAction } from '../dialogs/kit'

interface Props {
  mailbox: string
  parent?: string
  /** Mail that goes into the folder. */
  ids?: readonly string[]
}

/** A new folder on the mail server, at the top or inside another one. */
export function FolderDialog({ mailbox, parent, ids }: Props) {
  const folders = useStore((s) => s.mail.folders[mailbox])
  const box = useStore((s) => s.mail.boxes.find((b) => b.id === mailbox)?.name ?? '')
  const [name, setName] = useState('')
  const [inside, setInside] = useState(parent ?? '')
  const { busy, error, run } = useAction()
  useEffect(() => {
    if (!useStore.getState().mail.folders[mailbox])
      void useStore.getState().loadMailFolders(mailbox)
  }, [mailbox])
  const places = useMemo(() => allFolders(folderTree(folders ?? [])), [folders])
  const save = (): void =>
    void run(async () => {
      const folder = await getClient().mail.addFolder(mailbox, {
        name: name.trim(),
        parent_id: inside || undefined,
      })
      await useStore.getState().loadMailFolders(mailbox)
      if (inside) useFolders.getState().setOpen({ [inside]: true })
      closeDialog()
      if (ids) void useStore.getState().moveMail(ids, { folder })
      else useStore.getState().showToast('Folder made', { tone: 'done' })
    })
  return (
    <Modal
      label="New folder"
      title="New folder"
      sub={`In ${box}. Your other mail programs see it too.`}
      width={420}
      onClose={closeDialog}
      onSubmit={save}
      busy={busy}
      error={error}
      foot={
        <Buttons
          onClose={closeDialog}
          label={ids ? 'Make folder and move' : 'Make folder'}
          busy={busy}
          busyLabel="One moment…"
          disabled={!name.trim()}
        />
      }
    >
      <label className="mail-form-field">
        <span className="dlg-label">Name</span>
        <input
          className="input"
          data-autofocus
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="mail-form-field">
        <span className="dlg-label">Inside</span>
        <select className="input" value={inside} onChange={(e) => setInside(e.target.value)}>
          <option value="">No other folder</option>
          {places.map((n) => (
            <option key={n.key} value={n.key} disabled={!n.folder}>
              {'\u2003'.repeat(n.depth) + n.label}
            </option>
          ))}
        </select>
      </label>
    </Modal>
  )
}
