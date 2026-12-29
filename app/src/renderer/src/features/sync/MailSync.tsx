import { CircleAlert, Mail } from 'lucide-react'
import { useState } from 'react'
import { getClient } from '@/api/session'
import type { SyncMailSignIn, SyncStatus } from '@/api/types'
import { td } from '@/lib/i18n'
import { waitsFor } from '@/lib/mail'
import { useStore } from '@/store'
import { MicrosoftAgain } from '../mail/microsoft'
import { Row, Switch } from '../settings-parts/kit'
import { syncError } from './forms'
import { passwordGoesTo } from './mailSignIns'
import { refreshSyncStatus } from './syncState'

/** The switch for mail passwords. An older core does not have it. */
export function MailPasswords({ status }: { status: SyncStatus }) {
  const [busy, setBusy] = useState(false)
  if (status.mail_passwords === undefined) return null
  const set = (on: boolean): void => {
    setBusy(true)
    getClient()
      .syncOptions({ mail_passwords: on })
      .then(() => {
        if (!on)
          useStore
            .getState()
            .showToast(
              'Mail passwords leave your account. Your computers keep the ones they have.',
              { tone: 'done' },
            )
      })
      .catch((e: unknown) => useStore.getState().showToast(td(syncError(e)), { tone: 'error' }))
      .finally(() => {
        void refreshSyncStatus()
        setBusy(false)
      })
  }
  return (
    <>
      <Switch
        title="Also sync mail passwords"
        hint="Your other computers then get the passwords of the Gmail and IMAP mailboxes on this one, encrypted so that the sync server cannot read them. Off by default."
        checked={status.mail_passwords}
        disabled={busy}
        onChange={set}
      />
      {!status.mail_passwords && status.mail_passwords_account && (
        <Row
          title="Another computer syncs its mail passwords"
          hint="They are used here too. Passwords you type on this computer stay here until you turn the switch on."
        >
          <button className="btn" type="button" disabled={busy} onClick={() => set(false)}>
            Remove them from the account
          </button>
        </Row>
      )}
    </>
  )
}

/** A mailbox that is here through sync and still needs the person once. */
export function MailSignInRow({ box }: { box: SyncMailSignIn }) {
  if (box.provider === 'microsoft') return <MicrosoftRow box={box} />
  return box.kind === 'web' ? <WebRow box={box} /> : <PasswordRow box={box} />
}

function BoxText({
  box,
  warn,
  children,
}: {
  box: SyncMailSignIn
  warn?: boolean
  children: React.ReactNode
}) {
  return (
    <div className="srow-text">
      <b>{box.name === box.email ? box.email : `${box.name} (${box.email})`}</b>
      <span className={warn ? 'warn' : undefined}>{children}</span>
    </div>
  )
}

function WebRow({ box }: { box: SyncMailSignIn }) {
  return (
    <div className="srow account">
      <Mail size={20} aria-hidden="true" />
      <BoxText box={box}>
        Sign in once in its own page. That sign-in stays on this computer.
      </BoxText>
      <div className="srow-actions">
        <button
          className="btn primary"
          type="button"
          onClick={() => useStore.getState().openMailboxPage(box.id)}
        >
          Open
        </button>
      </div>
    </div>
  )
}

function MicrosoftRow({ box }: { box: SyncMailSignIn }) {
  const first = useStore((s) => waitsFor(box.id, s.mail.boxes))
  if (first) {
    return (
      <div className="srow">
        <BoxText box={box}>{`Opens with the sign-in of ${first.name}`}</BoxText>
      </div>
    )
  }
  return (
    <div className="srow stacked">
      <BoxText box={box}>Sign in once at Microsoft, in your browser.</BoxText>
      <div className="sync-actions">
        <MicrosoftAgain id={box.id} onDone={() => void refreshSyncStatus()} />
      </div>
    </div>
  )
}

function PasswordRow({ box }: { box: SyncMailSignIn }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const goesTo = passwordGoesTo(box)
  const submit = (e: React.FormEvent): void => {
    e.preventDefault()
    if (!password || busy) return
    setBusy(true)
    setError(null)
    getClient()
      .mail.change(box.id, { password })
      .then(() => refreshSyncStatus())
      .catch((err: unknown) => setError(syncError(err)))
      .finally(() => setBusy(false))
  }
  return (
    <form className="srow stacked" onSubmit={submit}>
      <BoxText box={box} warn={box.moved}>
        {box.moved
          ? `Another computer changed where this mailbox signs in. The password now goes to ${goesTo}. Only fill it in if you made that change.`
          : `Fill in the password once. It goes to ${goesTo}.`}
      </BoxText>
      <label className="sync-field">
        <span>{box.provider === 'gmail' ? 'App password' : 'Password'}</span>
        <input
          className="input"
          type="password"
          autoComplete="off"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      {error && (
        <p className="sproblem" role="alert">
          <CircleAlert size={14} aria-hidden="true" /> {error}
        </p>
      )}
      <div className="sync-actions">
        <button className="btn primary" type="submit" disabled={busy || !password}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </div>
    </form>
  )
}
