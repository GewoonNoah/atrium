import { Lock } from 'lucide-react'
import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import type { SyncMethod } from '@/api/types'
import { AuthCard, Field, Problem } from './authKit'
import { EmailFlow } from './EmailFlow'
import { syncError, useServerAddress } from './forms'
import { PasswordFlow } from './PasswordFlow'
import { DEFAULT_SYNC_SERVER, SERVER_EXPLANATION, serverName } from './server'
import { useSyncStatus } from './syncState'

interface Props {
  onRecoveryKey: (key: string, intro: string) => void
  /** Start on this form, for the card on the first-run screen. */
  initial?: 'create' | 'signin'
}

/** Making an account or signing in. The server decides how: a code by email, or a password. */
export function SignedOut({ onRecoveryKey, initial = 'create' }: Props) {
  const [server, setServer] = useServerAddress()
  const [asking, setAsking] = useState(!server)
  const [method, setMethod] = useState<SyncMethod | null>(null)
  const [password, setPassword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const locked = useSyncStatus()?.locked

  useEffect(() => {
    if (asking) return
    let alive = true
    getClient()
      .syncMethod(server)
      .then((m) => alive && setMethod(m))
      .catch((e: unknown) => {
        if (!alive) return
        setError(syncError(e))
        setAsking(true)
      })
    return () => {
      alive = false
    }
  }, [asking, server])

  const use = (address: string): void => {
    setError(null)
    setMethod(null)
    setPassword(false)
    setServer(address)
    setAsking(false)
  }

  return (
    <div className="auth">
      {locked && (
        <p className="sync-note" role="status">
          You are signed in on this computer, but your keyring is locked. Unlock it and restart
          Atrium, or sign in again.
        </p>
      )}
      {asking ? (
        <ServerForm key={server} address={server} error={error} onUse={use} />
      ) : !method ? (
        <AuthCard title="One moment">
          <span className="spinner" role="status" aria-label="Loading" />
        </AuthCard>
      ) : method.method === 'infaris' && !password ? (
        <EmailFlow
          server={server}
          invite={method.invite}
          open={method.open}
          onRecoveryKey={onRecoveryKey}
          onPassword={method.passwords ? () => setPassword(true) : undefined}
        />
      ) : (
        <PasswordFlow
          server={server}
          invite={method.invite}
          initial={password ? 'signin' : initial}
          onRecoveryKey={onRecoveryKey}
          onEmail={password ? () => setPassword(false) : undefined}
        />
      )}
      {!asking && (
        <p className="auth-switch">
          Syncs with {serverName(server)}.{' '}
          <button type="button" onClick={() => setAsking(true)}>
            Change
          </button>
        </p>
      )}
      <p className="auth-foot">
        <Lock size={13} aria-hidden="true" />
        <span>
          Optional and end-to-end encrypted: the sync server cannot read your data. Your chats and
          network sign-ins stay on this computer, unless you turn on Atrium in the cloud.
        </span>
      </p>
    </div>
  )
}

function ServerForm({
  address,
  error,
  onUse,
}: {
  address: string
  error: string | null
  onUse: (address: string) => void
}) {
  const [value, setValue] = useState(address)
  return (
    <AuthCard title="Choose your sync server" sub={SERVER_EXPLANATION}>
      <form
        className="sync-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          if (value.trim()) onUse(value.trim())
        }}
      >
        <Field label="Server address">
          <input
            className="input"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="https://sync.example.org"
            spellCheck={false}
            autoComplete="off"
            inputMode="url"
            autoFocus
          />
        </Field>
        {error && <Problem text={error} />}
        <button className="btn primary" type="submit" disabled={!value.trim()}>
          Continue
        </button>
      </form>
      {DEFAULT_SYNC_SERVER && address !== DEFAULT_SYNC_SERVER && (
        <div className="auth-links">
          <button type="button" onClick={() => onUse(DEFAULT_SYNC_SERVER)}>
            Use the standard server ({serverName(DEFAULT_SYNC_SERVER)})
          </button>
        </div>
      )}
    </AuthCard>
  )
}
