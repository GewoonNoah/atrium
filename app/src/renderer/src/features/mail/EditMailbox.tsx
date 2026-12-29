import { ImagePlus } from 'lucide-react'
import { useRef, useState } from 'react'
import type { Mailbox, MailboxPatch, MailPicture } from '@/api/mail'
import { getClient } from '@/api/session'
import { colorName, LABEL_COLORS } from '@/lib/labels'
import { boxColor } from '@/lib/mail'
import { readPicture } from '@/lib/signaturePicture'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { BoxMark } from './BoxMark'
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
      useStore.getState().showToast(`Removed ${box.name}`, { tone: 'done' })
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
  const [sender, setSender] = useState(box.sender ?? '')
  const [color, setColor] = useState(boxColor(box).toUpperCase())
  // The new picture; null takes the logo away, undefined leaves it.
  const [logo, setLogo] = useState<MailPicture | null>()
  const picker = useRef<HTMLInputElement>(null)
  const [notify, setNotify] = useState(box.notify)
  const [password, setPassword] = useState('')
  const { busy, error, run } = useAction()
  // The colour it has can be one of someone's own, from the command line.
  const colors = LABEL_COLORS.includes(color) ? LABEL_COLORS : [color, ...LABEL_COLORS]

  const save = (): void =>
    void run(async () => {
      const patch: MailboxPatch = {}
      if (name.trim() !== box.name) patch.name = name.trim()
      if (sender.trim() !== (box.sender ?? '')) patch.sender = sender.trim()
      if (color !== boxColor(box).toUpperCase()) patch.color = color
      if (logo !== undefined) patch.logo = logo?.data ?? ''
      if (notify !== box.notify) patch.notify = notify
      if (password) patch.password = password
      if (Object.keys(patch).length > 0) await useStore.getState().patchMailbox(box.id, patch)
      closeDialog()
    }, 'Could not save this. Try again.')

  const shown = logo ? `data:${logo.type};base64,${logo.data}` : logo === null ? '' : box.logo
  const choose = (file?: File): void =>
    void run(async () => {
      if (file) setLogo(await readPicture(file))
    })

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
        <span className="dlg-meta">Only you see this name.</span>
      </label>
      {box.kind === 'imap' && (
        <label className="mail-form-field">
          <span className="dlg-label">Sender name</span>
          <input
            className="input"
            value={sender}
            maxLength={60}
            placeholder={box.email}
            onChange={(e) => setSender(e.target.value)}
          />
          <span className="dlg-meta">
            People you write to see this name. Leave it empty to show only your address.
          </span>
        </label>
      )}
      <div className="mail-form-field">
        <span className="dlg-label">Colour</span>
        <div className="dlg-swatches" role="radiogroup" aria-label="Colour">
          {colors.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={c === color}
              aria-label={colorName(c)}
              title={colorName(c)}
              className="dlg-swatch"
              style={{ background: c }}
              onClick={() => setColor(c)}
            />
          ))}
        </div>
      </div>
      <div className="mail-form-field">
        <span className="dlg-label">Logo</span>
        <div className="mail-logo">
          <BoxMark
            box={{
              ...box,
              name: name.trim() || box.email,
              color,
              logo: shown,
              // The one of a new picture is made when it is saved.
              logo_dark: logo === undefined ? box.logo_dark : undefined,
            }}
            size={36}
          />
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => picker.current?.click()}
          >
            <ImagePlus size={15} aria-hidden="true" />
            {shown ? 'Another picture…' : 'Choose a logo…'}
          </button>
          {shown && (
            <button type="button" className="btn" disabled={busy} onClick={() => setLogo(null)}>
              Remove logo
            </button>
          )}
          <input
            ref={picker}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              choose(e.target.files?.[0])
              e.target.value = ''
            }}
          />
        </div>
        <span className="dlg-meta">Only you see it. A square picture works best.</span>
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
