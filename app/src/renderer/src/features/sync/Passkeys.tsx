import { KeyRound } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { SyncPasskey } from '@/api/types'
import { useNow } from '@/hooks/useNow'
import { td } from '@/lib/i18n'
import { Group, Row } from '../settings-parts/kit'
import { Problem } from './authKit'
import { ago } from './ago'
import { syncError } from './forms'

/** The passkeys that open this account in a browser. They are made there, shortly after signing in. */
export function Passkeys({
  load,
  remove,
  add,
  hint = 'With a passkey you sign in to Atrium in the browser with Face ID, a fingerprint or Windows Hello. Sign in there, and it asks whether you want one.',
}: {
  load: () => Promise<SyncPasskey[]>
  remove: (id: string) => Promise<void>
  /** The button to add one, and what is said about it. */
  add?: ReactNode
  hint?: string
}) {
  const [list, setList] = useState<SyncPasskey[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const now = useNow()
  const from = useRef(load)
  useEffect(() => {
    let alive = true
    from.current().then(
      (l) => alive && setList(l),
      (e: unknown) => alive && setError(syncError(e)),
    )
    return () => {
      alive = false
    }
  }, [])
  const drop = async (id: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await remove(id)
      setList((l) => l?.filter((p) => p.id !== id) ?? null)
    } catch (e) {
      setError(syncError(e))
    }
    setBusy(false)
  }
  return (
    <Group title="Passkeys for the browser">
      {list?.map((p) => (
        <div className="srow account" key={p.id}>
          <KeyRound size={20} aria-hidden="true" />
          <div className="srow-text">
            <b>{td(p.label)}</b>
            <span>{p.used ? `Last used ${ago(p.used, now)}.` : 'Not used yet.'}</span>
          </div>
          <div className="srow-actions">
            <button className="btn" type="button" disabled={busy} onClick={() => void drop(p.id)}>
              Remove
            </button>
          </div>
        </div>
      ))}
      <Row title={list?.length === 0 ? 'No passkeys yet' : 'Add a passkey'} hint={hint}>
        {add}
      </Row>
      {error && <Problem text={error} />}
    </Group>
  )
}
