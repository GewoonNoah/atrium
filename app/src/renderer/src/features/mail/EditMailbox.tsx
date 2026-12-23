import { useState } from 'react'
import type { Mailbox, MailboxPatch } from '@/api/mail'
import { getClient } from '@/api/session'
import { LABEL_COLORS } from '@/lib/labels'
import { boxColor } from '@/lib/mail'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { MicrosoftAgain } from './microsoft'
import { Buttons, Modal, closeDialog, useAction } from '../dialogs/kit'

/** `replaced`: the same mail is in Atrium itself now. */
export function confirmRemoveMailbox(box: Mailbox, replaced = false): void {
  useStore.getState().openDialog({
    type: 'confirm',
    title: replaced ? `Remove the web page of ${box.name}?` : `Remove ${box.name}?`,
    text: replaced
      ? 'This mailbox is in Atrium itself now. With its web page you would see the same mail twice.'
      : box.kind === 'web'
        ? 'Atrium forgets this mailbox and its sign-in on this computer. Your mail stays on the server.'
        : 'Atrium forgets the password and deletes its copy of the mail on this computer. Your mail stays on the server.',
    action: 'Remove mailbox',
    danger: true,
    run: async () => {
      await getClient().mail.remove(box.id)
      useStore.getState().showToast(`Removed ${box.name}`)
    },
  })
}

export function EditMailbox({ id }: { id: string }) {
  const box = useStore((s) => s.mail.boxes.find((b) => b.id === id))
  if (!box) return null
  return <Form box={box} />
}

function Form({ box }: { box: Mailbox }) {
  const [name, setName] = useState(box.name)
  const [color, setColor] = useState(boxColor(box).toUpperCase())
  const [notify, setNotify] = useState(box.notify)
  const [password, setPassword] = useState('')
  const { busy, error, run } = useAction()
  // The colour it has can be one of someone's own, from the command line.
  const colors = LABEL_COLORS.includes(color) ? LABEL_COLORS : [color, ...LABEL_COLORS]

  const save = (): void =>
    void run(async () => {
      const patch: MailboxPatch = {}
      if (name.trim() !== box.name) patch.name = name.trim()
      if (color !== boxColor(box).toUpperCase()) patch.color = color
      if (notify !== box.notify) patch.notify = notify
      if (password) patch.password = password
      if (Object.keys(patch).length > 0) await useStore.getState().patchMailbox(box.id, patch)
      closeDialog()
    }, 'Could not save this. Try again.')

  return (
    <Modal
      label="Edit mailbox"
      title="Edit mailbox"
      sub={box.email}
      width={440}
      onClose={closeDialog}
      onSubmit={save}
      busy={busy}
      error={error}
      foot={
        <Buttons
          onClose={closeDialog}
          label="Save"
          busyLabel={password ? 'Checking…' : 'Saving…'}
          busy={busy}
          extra={
            !isWebVersion && (
              <button
                type="button"
                className="btn danger"
                onClick={() => confirmRemoveMailbox(box)}
              >
                Remove…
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
          data-autofocus={box.state === 'needs_password' ? undefined : ''}
          value={name}
          maxLength={60}
          placeholder={box.email}
          onChange={(e) => setName(e.target.value)}
        />
        {box.kind === 'imap' && (
          <span className="dlg-meta">People you write to see this name as the sender.</span>
        )}
      </label>
      <div className="mail-form-field">
        <span className="dlg-label">Colour</span>
        <div className="dlg-swatches" role="radiogroup" aria-label="Colour">
          {colors.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={c === color}
              aria-label={c}
              className="dlg-swatch"
              style={{ background: c }}
              onClick={() => setColor(c)}
            />
          ))}
        </div>
      </div>
      <label className="dlg-check">
        <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
        Notify me about new mail
      </label>
      {!isWebVersion && box.provider === 'microsoft' && (
        <div className="mail-form-field">
          <span className="dlg-label">Sign-in at Microsoft</span>
          <MicrosoftAgain id={box.id} onDone={closeDialog} />
        </div>
      )}
      {!isWebVersion && box.kind === 'imap' && box.provider !== 'microsoft' && (
        <label className="mail-form-field">
          <span className="dlg-label">
            {box.provider === 'gmail' ? 'New app password' : 'New password'}
          </span>
          <input
            className="input"
            type="password"
            autoComplete="off"
            data-autofocus={box.state === 'needs_password' ? '' : undefined}
            value={password}
            placeholder="Leave empty to keep the one there is"
            onChange={(e) => setPassword(e.target.value)}
          />
          {box.secret_in === 'file' && (
            <span className="dlg-meta">
              This computer has no keychain that Atrium can use, so the password is in a file in the
              data folder of Atrium that only your user account can read.
            </span>
          )}
          {box.secret_in === 'keychain' && (
            <span className="dlg-meta">The password is in the keychain of this computer.</span>
          )}
        </label>
      )}
    </Modal>
  )
}
