import { useState, type ReactNode } from 'react'
import { ApiError } from '@/api/client'
import { Field, Problem, useSubmit } from './authKit'
import { CodeInput } from './CodeInput'

type SignIn = (code?: string) => Promise<void>

/**
 * useSubmit for signing in. When the account has two-step verification, `step` is the form that asks
 * for the code, to show in the place of the form that was sent. It then sends that one again.
 */
export function useSignIn() {
  const submit = useSubmit()
  const [waiting, setWaiting] = useState<SignIn | null>(null)
  const signIn = (action: SignIn): Promise<void> =>
    submit.run(async () => {
      try {
        await action()
      } catch (e) {
        if (!(e instanceof ApiError) || e.code !== 'sync_second_step') throw e
        setWaiting(() => action)
      }
    })
  const leave = (): void => {
    setWaiting(null)
    submit.setError(null)
  }
  const step: ReactNode = waiting && (
    <StepCode
      busy={submit.busy}
      error={submit.error}
      onCode={(code) => submit.run(() => waiting(code))}
      onBack={leave}
    />
  )
  return { ...submit, signIn, step, forgetStep: () => setWaiting(null) }
}

function StepCode({
  busy,
  error,
  onCode,
  onBack,
}: {
  busy: boolean
  error: string | null
  onCode: (code: string) => Promise<void>
  onBack: () => void
}) {
  const [backup, setBackup] = useState(false)
  const [code, setCode] = useState('')
  const send = (value: string): void => void onCode(value).then(() => setCode(''))
  return (
    <form
      className="sync-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        if (code.trim()) send(code.trim())
      }}
    >
      <p className="sync-step">
        {backup
          ? 'Type one of the backup codes you saved when you turned on two-step verification. Each works once.'
          : 'Type the code that your authenticator app shows for Atrium.'}
      </p>
      {backup ? (
        <Field label="Backup code">
          <input
            className="input sync-mono"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            autoFocus
          />
        </Field>
      ) : (
        <CodeInput length={6} value={code} disabled={busy} onChange={setCode} onComplete={send} />
      )}
      {error && <Problem text={error} />}
      {backup && (
        <button className="btn primary" type="submit" disabled={busy || !code.trim()}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      )}
      <div className="auth-links">
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBackup(!backup)
            setCode('')
          }}
        >
          {backup ? 'Use the authenticator app' : 'Use a backup code'}
        </button>
        <button type="button" disabled={busy} onClick={onBack}>
          Back
        </button>
      </div>
    </form>
  )
}
