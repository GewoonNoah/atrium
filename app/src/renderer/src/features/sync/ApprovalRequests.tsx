import { useEffect, useState } from 'react'
import { ApiError } from '@/api/client'
import { getClient } from '@/api/session'
import type { SyncApproval } from '@/api/types'
import { td } from '@/lib/i18n'
import { isWebVersion } from '@/lib/web'
import { busyHere } from '@/lib/front'
import { notify } from '@/lib/notify'
import { useStore } from '@/store'
import { Modal, useAction } from '../dialogs/kit'
import { useApprovals } from './approvals'
import { CodeInput } from './CodeInput'
import { syncError } from './forms'

/**
 * How often to look, in ms: while the code is about to come, while Atrium is in use, and
 * otherwise. All computers of an account together may ask 60 times a minute.
 */
const SOON = 1500
const IN_USE = 5000
const AWAY = 15_000

const DIGITS = 6

/** Asks the person to let in a computer or browser that wants to sign in, wherever they are in Atrium. */
export function ApprovalRequests() {
  // Not only once the chats are there: they can come from a cloud that is locked or away, and this
  // computer approves without it.
  const ready = useStore((s) => s.coreStatus === 'ready')
  const sample = useStore((s) => s.sample)
  const busy = useStore(
    (s) => s.dialog !== null || s.login.network !== null || s.agentLogin !== null,
  )
  const request = useApprovals((s) => s.list.find((a) => !s.later.includes(a.id)))
  const id = request?.id
  const soon = useApprovals((s) => !!request && s.taken === request.id && !request.ready)

  useEffect(() => {
    if (!ready || sample || isWebVersion) return // a computer approves, a browser cannot
    let alive = true
    let looking = false
    let timer: ReturnType<typeof setTimeout>
    const look = async (): Promise<void> => {
      if (looking) return
      looking = true
      clearTimeout(timer)
      await useApprovals
        .getState()
        .look()
        .catch(() => undefined) // offline: the next one
      looking = false
      if (alive)
        timer = setTimeout(() => void look(), soon ? SOON : document.hasFocus() ? IN_USE : AWAY)
    }
    const now = (): void => void look()
    now()
    // Somebody who just asked in a browser comes here next.
    window.addEventListener('focus', now)
    return () => {
      alive = false
      clearTimeout(timer)
      window.removeEventListener('focus', now)
    }
  }, [ready, sample, soon])

  useEffect(() => {
    if (!id || busyHere()) return
    notify({
      title: 'Somebody wants to sign in to your Atrium account',
      body: 'Was that you? Open Atrium to approve it.',
      chatId: '',
    })
  }, [id])

  if (!request || busy) return null
  return <Request key={request.id} request={request} />
}

function Request({ request }: { request: SyncApproval }) {
  const { id, ready, elsewhere } = request
  const taken = useApprovals((s) => s.taken === id)
  const { take, close, drop } = useApprovals.getState()
  const [code, setCode] = useState('')
  const { busy, error, setError, run } = useAction()
  const who = td(request.label) || 'A computer'
  const typing = !elsewhere && (taken || ready)

  const deny = (): void =>
    void run(async () => {
      await getClient().syncDeny(id)
      drop(id)
    })
  const approve = (value: string): void =>
    void run(async () => {
      try {
        await getClient().syncApprove(id, value)
      } catch (e) {
        setCode('')
        if (e instanceof ApiError && e.code === 'sync_too_many_codes') {
          drop(id)
          useStore.getState().showToast(td(syncError(e)), { tone: 'error' })
          return
        }
        throw new Error(td(syncError(e)), { cause: e })
      }
      drop(id)
      useStore.getState().showToast(`Approved. ${who} is signed in.`, { tone: 'done' })
    })

  return (
    <Modal
      label="Sign-in request"
      title={typing ? 'Type the code from the other screen' : `${who} wants to sign in`}
      sub={
        elsewhere
          ? 'Another computer took this request. Type the code there, or deny it and ask again.'
          : typing
            ? `${who} shows a code of 6 digits.`
            : 'It gets access to your Atrium account. Approve only if you started this yourself.'
      }
      width={420}
      onClose={() => close(id)}
      onSubmit={() => {
        if (!typing && !elsewhere) void run(() => take(id))
        else if (ready && code.length === DIGITS) approve(code)
      }}
      busy={busy}
      error={error}
      foot={
        <>
          <button className="btn" type="button" disabled={busy} onClick={deny}>
            Deny
          </button>
          {elsewhere ? (
            <button className="btn primary" type="button" onClick={() => close(id)}>
              Close
            </button>
          ) : typing ? (
            <button
              className="btn primary"
              type="submit"
              disabled={busy || !ready || code.length !== DIGITS}
            >
              {busy ? 'Approving…' : 'Approve'}
            </button>
          ) : (
            <button className="btn primary" type="submit" data-autofocus disabled={busy}>
              Enter the code
            </button>
          )}
        </>
      }
    >
      {typing &&
        (ready ? (
          <CodeInput
            length={DIGITS}
            value={code}
            disabled={busy}
            onChange={(v) => {
              setCode(v)
              setError(null)
            }}
            onComplete={approve}
          />
        ) : (
          <p className="auth-asking" role="status">
            <span className="spinner" aria-hidden="true" /> Waiting for the code to show there…
          </p>
        ))}
    </Modal>
  )
}
