import { useState } from 'react'
import { getClient } from '@/api/session'
import { dateLocale } from '@/lib/i18n'
import { useStore } from '@/store'
import { AuthCard, Field, PairWait, Problem, useSubmit } from './authKit'
import {
  loadStartOver,
  passwordProblem,
  saveStartOver,
  type StartOverNote,
  MIN_PASSWORD,
} from './forms'
import { useSignIn } from './SecondStep'
import { platformLabel } from './server'
import { refreshSyncStatus } from './syncState'

export type Mode = 'create' | 'signin' | 'approve' | 'forgot'

const TITLES: Record<Mode, { title: string; sub: string }> = {
  create: { title: 'Create your account', sub: 'Your settings and labels, on all your computers.' },
  signin: { title: 'Welcome back', sub: 'Sign in to bring your settings and labels here.' },
  approve: {
    title: 'Approve on another computer',
    sub: 'Skip the password: compare a short code on both screens.',
  },
  forgot: { title: 'Forgot your password?', sub: 'There are three ways back in.' },
}

interface Props {
  server: string
  /** The server only makes accounts for people with an invite code. */
  invite: boolean
  initial: Mode
  onRecoveryKey: (key: string, intro: string) => void
  /** The server makes new accounts by email only: this leads there. */
  onEmail?: () => void
}

/** Account name and password, for sync servers without Infaris Auth and accounts from before it. */
export function PasswordFlow({ server, invite, initial, onRecoveryKey, onEmail }: Props) {
  const [mode, setMode] = useState<Mode>(initial)
  const back = (): void => setMode('signin')
  return (
    <AuthCard {...TITLES[mode]} onBack={mode === 'approve' || mode === 'forgot' ? back : undefined}>
      {mode === 'create' && (
        <CreateForm server={server} invite={invite} onRecoveryKey={onRecoveryKey} />
      )}
      {mode === 'signin' && <SignInForm server={server} onMode={setMode} />}
      {mode === 'approve' && <ApproveForm server={server} />}
      {mode === 'forgot' && (
        <ForgotPassword server={server} onBack={back} onRecoveryKey={onRecoveryKey} />
      )}
      {onEmail && mode === 'signin' && (
        <p className="auth-switch">
          No password?{' '}
          <button type="button" onClick={onEmail}>
            Continue with email
          </button>
        </p>
      )}
      {!onEmail && (mode === 'create' || mode === 'signin') && (
        <p className="auth-switch">
          {mode === 'create' ? 'Already have an account?' : 'New to Atrium?'}{' '}
          <button type="button" onClick={() => setMode(mode === 'create' ? 'signin' : 'create')}>
            {mode === 'create' ? 'Sign in' : 'Create an account'}
          </button>
        </p>
      )}
    </AuthCard>
  )
}

/** Asks for the account name, then lets another computer approve this one. */
function ApproveForm({ server }: { server: string }) {
  const [user, setUser] = useState('')
  const [waiting, setWaiting] = useState(false)
  const { busy, error, setError, run } = useSubmit()
  const start = (e: React.FormEvent): void => {
    e.preventDefault()
    if (!user.trim()) return setError('Enter your account name.')
    void run(async () => {
      await getClient().syncPairStart({ server, user: user.trim(), label: platformLabel() })
      setWaiting(true)
    })
  }
  if (waiting)
    return (
      <PairWait
        onEnd={(problem) => {
          setWaiting(false)
          setError(problem)
        }}
      />
    )
  return (
    <form className="sync-form" onSubmit={start} noValidate>
      <Field label="Account name">
        <input
          className="input"
          value={user}
          onChange={(e) => setUser(e.target.value)}
          autoComplete="username"
          spellCheck={false}
          autoFocus
        />
      </Field>
      {error && <Problem text={error} />}
      <button className="btn primary" type="submit" disabled={busy}>
        Ask the other computer
      </button>
    </form>
  )
}

function CreateForm({
  server,
  invite: needsInvite,
  onRecoveryKey,
}: Omit<Props, 'initial' | 'onEmail'>) {
  const [user, setUser] = useState('')
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [invite, setInvite] = useState('')
  const { busy, error, setError, run } = useSubmit()

  const submit = (e: React.FormEvent): void => {
    e.preventDefault()
    if (!user.trim()) return setError('Choose an account name.')
    const problem = passwordProblem(password, again)
    if (problem) return setError(problem)
    void run(async () => {
      const { recovery_key } = await getClient().syncSignUp({
        server,
        user: user.trim(),
        password,
        invite: invite.trim() || undefined,
      })
      await refreshSyncStatus()
      onRecoveryKey(recovery_key, 'Your account is ready. One more step.')
    })
  }

  return (
    <form className="sync-form" onSubmit={submit} noValidate>
      <Field label="Account name" hint="Not an email address. The server can see this name.">
        <input
          className="input"
          value={user}
          onChange={(e) => setUser(e.target.value)}
          autoComplete="username"
          spellCheck={false}
        />
      </Field>
      <Field
        label="Password"
        hint={`At least ${MIN_PASSWORD} characters. Nobody can reset it for you; the recovery key is your backup.`}
      >
        <input
          className="input"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
        />
      </Field>
      <Field label="Password again">
        <input
          className="input"
          type="password"
          value={again}
          onChange={(e) => setAgain(e.target.value)}
          autoComplete="new-password"
        />
      </Field>
      {needsInvite && (
        <Field label="Invite code" hint="From whoever runs the server.">
          <input
            className="input"
            value={invite}
            onChange={(e) => setInvite(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
      )}
      {error && <Problem text={error} />}
      <button className="btn primary" type="submit" disabled={busy}>
        {busy ? 'Creating…' : 'Create account'}
      </button>
    </form>
  )
}

function SignInForm({ server, onMode }: { server: string; onMode: (mode: Mode) => void }) {
  const [user, setUser] = useState('')
  const [password, setPassword] = useState('')
  const { busy, error, setError, signIn, step } = useSignIn()

  const submit = (e: React.FormEvent): void => {
    e.preventDefault()
    if (!user.trim() || !password) return setError('Enter your account name and password.')
    void signIn(async (code) => {
      await getClient().syncSignIn({ server, user: user.trim(), password, code })
      await refreshSyncStatus()
      useStore.getState().showToast('Signed in. Your settings are on their way.', { tone: 'done' })
    })
  }

  if (step) return step
  return (
    <form className="sync-form" onSubmit={submit} noValidate>
      <Field label="Account name">
        <input
          className="input"
          value={user}
          onChange={(e) => setUser(e.target.value)}
          autoComplete="username"
          spellCheck={false}
        />
      </Field>
      <Field label="Password">
        <input
          className="input"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
        />
      </Field>
      {error && <Problem text={error} />}
      <button className="btn primary" type="submit" disabled={busy}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
      <div className="auth-links">
        <button type="button" onClick={() => onMode('approve')}>
          Approve on another computer
        </button>
        <button type="button" onClick={() => onMode('forgot')}>
          Forgot password
        </button>
      </div>
    </form>
  )
}

function ForgotPassword({
  server,
  onBack,
  onRecoveryKey,
}: {
  server: string
  onBack: () => void
  onRecoveryKey: Props['onRecoveryKey']
}) {
  const [user, setUser] = useState('')
  const [key, setKey] = useState('')
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const { busy, error, setError, run, signIn, step } = useSignIn()
  const [over, setOver] = useState<StartOverNote | null>(loadStartOver)
  const [confirming, setConfirming] = useState(false)
  const [done, setDone] = useState(false)

  const recover = (e: React.FormEvent): void => {
    e.preventDefault()
    if (!user.trim() || !key.trim()) return setError('Enter your account name and recovery key.')
    const problem = passwordProblem(password, again)
    if (problem) return setError(problem)
    void signIn(async (code) => {
      const { recovery_key } = await getClient().syncRecover({
        server,
        user: user.trim(),
        password,
        recovery_key: key,
        code,
      })
      await refreshSyncStatus()
      onRecoveryKey(
        recovery_key,
        'Your password is changed. The key you just used no longer works, so here is a new one.',
      )
    })
  }

  const request = (): void => {
    if (!user.trim()) return setError('Enter your account name first.')
    void run(async () => {
      const { wait_ms } = await getClient().syncStartOver({ server, user: user.trim() })
      const note = { server, user: user.trim(), after: Date.now() + wait_ms }
      saveStartOver(note)
      setOver(note)
      setConfirming(false)
    })
  }

  const finish = (): void => {
    if (!over) return
    void run(async () => {
      await getClient().syncConfirmStartOver({ server: over.server, user: over.user })
      saveStartOver(null)
      setOver(null)
      setDone(true)
    })
  }

  const now = Date.now()
  if (step) return step
  return (
    <div className="sync-form">
      <h3 className="sync-h">If you have your recovery key</h3>
      <form className="sync-form" onSubmit={recover} noValidate>
        <Field label="Account name">
          <input
            className="input"
            value={user}
            onChange={(e) => setUser(e.target.value)}
            autoComplete="username"
            spellCheck={false}
          />
        </Field>
        <Field label="Recovery key" hint="Upper or lower case, with or without dashes.">
          <textarea
            className="input sync-mono"
            rows={2}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        </Field>
        <Field label="New password">
          <input
            className="input"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
          />
        </Field>
        <Field label="New password again">
          <input
            className="input"
            type="password"
            value={again}
            onChange={(e) => setAgain(e.target.value)}
            autoComplete="new-password"
          />
        </Field>
        <button className="btn primary" type="submit" disabled={busy}>
          Set new password
        </button>
      </form>

      <h3 className="sync-h">If another computer is still signed in</h3>
      <p className="sync-step">
        Open Atrium there, go to Settings, Account and sync and choose Change password. It does not
        ask for the old password.
      </p>

      <h3 className="sync-h">If you have neither</h3>
      <p className="sync-step">
        Start over removes your encrypted sync data from the server, so you can make the account
        again. Nobody can read that data without your password or recovery key, so it cannot be
        recovered. Your network accounts and the messages on any computer that still works are not
        touched.
      </p>
      {done && (
        <p className="sync-step">
          <b>Done.</b> The server data is gone. You can now create the account again with the same
          name.
        </p>
      )}
      {over && !done && (
        <p className="sync-step">
          {over.after > now ? (
            <>
              A start over is waiting. It can be finished after{' '}
              <b>{new Date(over.after).toLocaleString(dateLocale)}</b>. If you sign in or a
              signed-in computer comes online before then, it is cancelled.
            </>
          ) : (
            <>The waiting time is over. Finish the start over to clear the server data.</>
          )}
        </p>
      )}
      {error && <Problem text={error} />}
      <div className="sync-actions">
        {over && !done ? (
          <button
            className="btn danger"
            type="button"
            disabled={busy || over.after > now}
            onClick={finish}
          >
            Finish start over
          </button>
        ) : confirming ? (
          <>
            <button className="btn danger" type="button" disabled={busy} onClick={request}>
              Yes, request a start over
            </button>
            <button className="btn" type="button" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </>
        ) : (
          <button className="btn" type="button" onClick={() => setConfirming(true)}>
            Start over…
          </button>
        )}
        <button className="btn quiet" type="button" onClick={onBack}>
          Back
        </button>
      </div>
      {confirming && (
        <p className="sync-warn">
          After you request it there is a waiting time (30 days, unless the server owner set
          another) that protects the account from someone else doing this. The start over is
          cancelled when you or any signed-in computer signs in during that time.
        </p>
      )}
    </div>
  )
}
