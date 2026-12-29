import { ArrowLeft, CircleAlert } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ApiError } from '@/api/client'
import { getClient } from '@/api/session'
import type { SyncPairStatus } from '@/api/types'
import { Logo } from '@/components/Logo'
import { td } from '@/lib/i18n'
import { useStore } from '@/store'
import { syncError } from './forms'
import { refreshSyncStatus } from './syncState'

/** The one card everything about signing in happens on. */
export function AuthCard({
  title,
  sub,
  onBack,
  children,
}: {
  title: string
  sub?: ReactNode
  onBack?: () => void
  children: ReactNode
}) {
  return (
    <section className="auth-card" aria-label={title}>
      {onBack && (
        <button className="icon-btn auth-back" type="button" aria-label="Back" onClick={onBack}>
          <ArrowLeft size={18} aria-hidden="true" />
        </button>
      )}
      <header>
        <Logo size={44} />
        <h3>{title}</h3>
        {sub && <p>{sub}</p>}
      </header>
      {children}
    </section>
  )
}

/** A form field with its label and hint. */
export function Field({
  label,
  hint,
  children,
}: {
  label: string
  hint?: ReactNode
  children: ReactNode
}) {
  return (
    <label className="sync-field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  )
}

export function Problem({ text }: { text: string }) {
  return (
    <p className="sproblem" role="alert">
      <CircleAlert size={14} aria-hidden="true" /> {td(text)}
    </p>
  )
}

export function useSubmit() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const running = useRef(false)
  const run = async (action: () => Promise<void>): Promise<void> => {
    if (running.current) return
    running.current = true
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (e) {
      setError(syncError(e))
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  return { busy, error, setError, run }
}

const POLL = 1000
/** How many times in a row the server may be out of reach before waiting ends: about a minute. */
const PATIENCE = 20

/** The connection was gone for a moment; the request itself is still there. */
const passing = (e: unknown): boolean =>
  !(e instanceof ApiError) || e.status >= 500 || e.status === 429 || e.code === 'offline'

/**
 * The new computer, after it asked to be let in: waits for the other one and shows the code
 * to type there. onEnd gets what went wrong, or null when the person cancelled.
 */
export function PairWait({ onEnd }: { onEnd: (problem: string | null) => void }) {
  const [state, setState] = useState<SyncPairStatus>({ state: 'waiting' })
  const [away, setAway] = useState(false)
  const { busy, error, run } = useSubmit()
  const end = useRef(onEnd)
  useEffect(() => {
    end.current = onEnd
  })
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    let missed = 0
    const poll = (): void => {
      timer = setTimeout(
        () => {
          getClient()
            .syncPairStatus()
            .then((s) => {
              if (!alive) return
              missed = 0
              setAway(false)
              if (s.state === 'denied')
                return end.current('The request was declined or ran out. You can ask again.')
              setState(s)
              if (s.state !== 'confirm') poll()
            })
            .catch((e: unknown) => {
              if (!alive) return
              if (!passing(e) || ++missed > PATIENCE) return end.current(syncError(e))
              if (missed > 1) setAway(true)
              poll()
            })
        },
        POLL * (missed > 0 ? 3 : 1),
      )
    }
    poll()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [])

  const answer = (yes: boolean): void =>
    void run(async () => {
      await getClient().syncPairConfirm(yes)
      if (!yes) return end.current('Nothing was signed in. You can ask again.')
      await refreshSyncStatus()
      useStore.getState().showToast('Approved. Your settings are on their way.', { tone: 'done' })
    })

  if (state.state === 'confirm')
    return (
      <div className="sync-form auth-wait" aria-live="polite">
        <p className="sync-step">
          <b>Did your other computer say that the code is right?</b> Go on only if you typed{' '}
          {state.code} there yourself. If not, somebody else may have answered.
        </p>
        {error && <Problem text={error} />}
        <button className="btn primary" type="button" disabled={busy} onClick={() => answer(true)}>
          {busy ? 'Signing in…' : 'Yes, it did'}
        </button>
        <button className="btn" type="button" disabled={busy} onClick={() => answer(false)}>
          No
        </button>
      </div>
    )

  return (
    <div className="sync-form auth-wait" aria-live="polite">
      {state.state === 'compare' ? (
        <>
          <div className="sync-code" role="group" aria-label="Comparison code">
            {state.code}
          </div>
          <p className="sync-step">
            <b>Type this code on your other computer.</b> If it asks for a code you did not start,
            press Deny there.
          </p>
        </>
      ) : (
        <>
          <span className="spinner" role="status" aria-label="Waiting for approval" />
          <p className="sync-step">
            <b>Open Atrium on a computer where you are signed in.</b> Press “Enter the code” there
            and the code shows up here. This works for 10 minutes.
          </p>
        </>
      )}
      {away && <Problem text="No connection right now. Trying again…" />}
      <button className="btn" type="button" onClick={() => onEnd(null)}>
        Cancel
      </button>
    </div>
  )
}
