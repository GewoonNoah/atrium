import { useState } from 'react'
import { getClient } from '@/api/session'
import { useStore } from '@/store'
import { Modal, useAction } from '../dialogs/kit'
import { MIN_PASSWORD, passwordProblem } from './forms'
import { refreshSyncStatus } from './syncState'

const MOVE_ON = 'Your network accounts and messages on this computer are not affected.'

/** Shows a recovery key that was just made. */
export type ShowKey = (key: string, intro: string) => void

export const NEW_KEY_INTRO =
  'This is a new key. The old key and every older copy of your data key stopped working. Your data and networks are untouched.'

export function ChangePasswordDialog({
  onClose,
  onRecoveryKey,
}: {
  onClose: () => void
  onRecoveryKey: ShowKey
}) {
  const [oldPassword, setOld] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [others, setOthers] = useState(false)
  const [rotate, setRotate] = useState(false)
  const { busy, error, setError, run } = useAction()
  const submit = (): void => {
    const problem = passwordProblem(next, again)
    if (problem) return setError(problem)
    void run(async () => {
      const out = await getClient().syncChangePassword({
        old_password: oldPassword || undefined,
        new_password: next,
        revoke_others: others,
        rotate,
      })
      await refreshSyncStatus()
      useStore.getState().showToast('Password changed', { tone: 'done' })
      onClose()
      if (out.recovery_key) onRecoveryKey(out.recovery_key, NEW_KEY_INTRO)
    })
  }
  return (
    <Modal
      label="Change password"
      title="Change password"
      sub="This changes the password of your Atrium account, not of any network."
      onClose={onClose}
      onSubmit={submit}
      busy={busy}
      error={error}
      foot={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="submit" disabled={busy}>
            Change password
          </button>
        </>
      }
    >
      <label className="dlg-label">
        Current password
        <input
          className="input"
          type="password"
          autoComplete="current-password"
          value={oldPassword}
          onChange={(e) => setOld(e.target.value)}
          data-autofocus
        />
        <span className="dlg-hint">
          Optional on a computer that is already signed in. Leave it empty if you forgot it.
        </span>
      </label>
      <label className="dlg-label">
        New password
        <input
          className="input"
          type="password"
          autoComplete="new-password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
        />
        <span className="dlg-hint">At least {MIN_PASSWORD} characters.</span>
      </label>
      <label className="dlg-label">
        New password again
        <input
          className="input"
          type="password"
          autoComplete="new-password"
          value={again}
          onChange={(e) => setAgain(e.target.value)}
        />
      </label>
      <label className="dlg-check">
        <input type="checkbox" checked={others} onChange={(e) => setOthers(e.target.checked)} />
        <span>Sign out my other computers</span>
      </label>
      <p className="dlg-hint">
        {others
          ? 'Each other computer asks once for the new password and then carries on. Nothing is lost.'
          : 'Your other computers keep working without asking.'}
      </p>
      <label className="dlg-check">
        <input type="checkbox" checked={rotate} onChange={(e) => setRotate(e.target.checked)} />
        <span>
          <b>Also replace the key that protects my data</b>
          <span className="dlg-hint">
            Choose this if a computer was lost or someone else knew your password. It also makes a
            new recovery key. Your other computers ask for the new password once.
          </span>
        </span>
      </label>
    </Modal>
  )
}

/** Replaces the data key and the recovery key; the password, if there is one, proves it is you. */
export function NewKeyDialog({
  advised,
  passwordless,
  onClose,
  onRecoveryKey,
}: {
  advised?: boolean
  passwordless: boolean
  onClose: () => void
  onRecoveryKey: ShowKey
}) {
  const [password, setPassword] = useState('')
  const { busy, error, run } = useAction()
  const submit = (): void => {
    if (!passwordless && !password) return
    void run(async () => {
      const { recovery_key } = await getClient().syncNewRecoveryKey(password)
      await refreshSyncStatus()
      onClose()
      onRecoveryKey(recovery_key, NEW_KEY_INTRO)
    })
  }
  return (
    <Modal
      label="Replace your key"
      title="Make a new recovery key"
      sub="Everything is sealed again with a new key. The old recovery key and any older copy of your data stop working."
      onClose={onClose}
      onSubmit={submit}
      busy={busy}
      error={error}
      foot={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn primary"
            type="submit"
            disabled={busy || (!passwordless && !password)}
          >
            Replace the key
          </button>
        </>
      }
    >
      {advised && (
        <p className="dlg-hint">
          A computer was signed out, but it still has the old key. Replacing the key makes sure it
          can read nothing new.
        </p>
      )}
      {!passwordless && (
        <label className="dlg-label">
          Your password
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            data-autofocus
          />
        </label>
      )}
      <p className="dlg-hint">
        {passwordless
          ? 'Your other computers ask you to sign in once, with the new key or your approval, then carry on.'
          : 'Your other computers ask for your password once, then carry on.'}{' '}
        Your networks and messages are not touched.
      </p>
    </Modal>
  )
}

export function SignOutDialog({ onClose }: { onClose: () => void }) {
  const [remove, setRemove] = useState(false)
  const [sure, setSure] = useState(false)
  const { busy, error, run } = useAction()
  const accounts = useStore((s) => Object.keys(s.accounts).length)
  const boxes = useStore((s) => s.mail.boxes.length)
  const submit = (): void => {
    if (remove && !sure) return
    void run(async () => {
      await getClient().syncSignOut(remove)
      await refreshSyncStatus()
      if (remove) await useStore.getState().loadAll()
      onClose()
    })
  }
  return (
    <Modal
      label="Sign out"
      title="Sign out of your Atrium account"
      sub="This computer stops syncing. Your synced data stays on the server for your other computers."
      onClose={onClose}
      onSubmit={submit}
      busy={busy}
      error={error}
      foot={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            className={`btn ${remove ? 'danger' : 'primary'}`}
            type="submit"
            disabled={busy || (remove && !sure)}
          >
            {remove ? 'Sign out and remove' : 'Sign out'}
          </button>
        </>
      }
    >
      <fieldset className="sync-choice">
        <legend className="sr-only">What happens to this computer</legend>
        <label className="dlg-check">
          <input type="radio" name="keep" checked={!remove} onChange={() => setRemove(false)} />
          <span>
            <b>Keep my networks, mailboxes and messages on this computer</b>
            <span className="dlg-hint">
              Recommended. Nothing is disconnected. Settings that were synced stay as they are.
            </span>
          </span>
        </label>
        <label className="dlg-check">
          <input type="radio" name="keep" checked={remove} onChange={() => setRemove(true)} />
          <span>
            <b>Also remove my networks, mailboxes and messages from this computer</b>
            <span className="dlg-hint">
              {accounts === 0
                ? 'No networks are connected here.'
                : `Signs out of ${accounts} connected ${accounts === 1 ? 'network' : 'networks'} here and deletes their messages from this computer. You can connect them again later.`}
              {boxes > 0 &&
                ' Mailboxes and their passwords go off this computer; the mail itself stays with your provider.'}
            </span>
          </span>
        </label>
      </fieldset>
      {remove && (
        <label className="dlg-check">
          <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />
          <span>I understand that messages that are only on this computer are lost</span>
        </label>
      )}
      <p className="dlg-hint">
        Scheduled messages made on another computer are taken off this list, because only that
        computer can send them.
      </p>
    </Modal>
  )
}

export function DeleteAccountDialog({ user, onClose }: { user: string; onClose: () => void }) {
  const [typed, setTyped] = useState('')
  const { busy, error, run } = useAction()
  const ok = typed.trim().toLowerCase() === user.toLowerCase()
  const submit = (): void => {
    if (!ok) return
    void run(async () => {
      await getClient().syncDeleteAccount()
      await refreshSyncStatus()
      useStore.getState().showToast('Your Atrium account was deleted', { tone: 'done' })
      onClose()
    })
  }
  return (
    <Modal
      label="Delete account"
      title="Delete your Atrium account"
      sub="This removes your account and all its synced data from the sync server, for good."
      onClose={onClose}
      onSubmit={submit}
      busy={busy}
      error={error}
      foot={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn danger" type="submit" disabled={busy || !ok}>
            Delete account
          </button>
        </>
      }
    >
      <ul className="sync-list">
        <li>Your other computers stop syncing. They keep everything they already have.</li>
        <li>{MOVE_ON}</li>
        <li>
          Your Atrium account is separate from your network accounts. Deleting it never signs you
          out of Signal, WhatsApp or any other network.
        </li>
        <li>Scheduled messages made on other computers will no longer be sent from here.</li>
      </ul>
      <label className="dlg-label">
        Type <b>{user}</b> to confirm
        <input
          className="input"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          spellCheck={false}
          autoComplete="off"
          data-autofocus
        />
      </label>
    </Modal>
  )
}

export function RevokeDialog({
  device,
  passwordless,
  onClose,
  onDone,
  onRecoveryKey,
}: {
  device: { id: string; name: string }
  passwordless: boolean
  onClose: () => void
  onDone: () => void
  onRecoveryKey: ShowKey
}) {
  const [password, setPassword] = useState('')
  const [replace, setReplace] = useState(true)
  const { busy, error, run } = useAction()
  const submit = (): void =>
    void run(async () => {
      if (passwordless ? replace : password) {
        // The key is replaced too, so this computer can read nothing from now on.
        const { recovery_key } = await getClient().syncRevokeDeviceKey(device.id, password)
        await refreshSyncStatus()
        onDone()
        onClose()
        onRecoveryKey(recovery_key, NEW_KEY_INTRO)
        return
      }
      await getClient().syncRevokeDevice(device.id)
      await refreshSyncStatus()
      onDone()
      onClose()
    })
  return (
    <Modal
      label="Sign out a computer"
      title={`Sign ${device.name || 'this computer'} out`}
      sub="It stops syncing with your Atrium account. It keeps everything it already has, including its networks and messages."
      onClose={onClose}
      onSubmit={submit}
      busy={busy}
      error={error}
      foot={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="submit" disabled={busy}>
            Sign it out
          </button>
        </>
      }
    >
      {passwordless ? (
        <label className="dlg-check">
          <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
          <span>
            <b>Also replace the key that protects my data</b>
            <span className="dlg-hint">
              Recommended, so that computer reads nothing new. You get a new recovery key, and your
              other computers ask you to sign in once.
            </span>
          </span>
        </label>
      ) : (
        <label className="dlg-label">
          Your password (recommended)
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            data-autofocus
          />
          <span className="dlg-hint">
            With it, the key to your data is replaced too, so that computer reads nothing new.
            Without it, it keeps the old key and Atrium reminds you to replace it.
          </span>
        </label>
      )}
    </Modal>
  )
}
