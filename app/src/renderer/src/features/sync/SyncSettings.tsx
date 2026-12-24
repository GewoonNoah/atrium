import { useState } from 'react'
import { LoadFailed } from '@/components/LoadFailed'
import { later } from '@/lib/later'
import { RecoveryKeyDialog } from './RecoveryKey'
import { SignedIn } from './SignedIn'
import { SignedOut } from './SignedOut'
import { SyncNotReady } from './SyncNotReady'
import { takeSignInRequest, useSyncStatus } from './syncState'

interface Held {
  key: string
  intro: string
}

const WebAccount =
  import.meta.env.VITE_ATRIUM_WEB === true
    ? later(() => import('@/web/WebAccount').then((m) => m.default), LoadFailed)
    : null

/** Settings page "Account and sync". Everything on it is optional. */
export function SyncSettings() {
  return WebAccount ? <WebAccount /> : <ComputerSync />
}

function ComputerSync() {
  const status = useSyncStatus()
  const [key, setKey] = useState<Held | null>(null)
  const [initialMode] = useState<'create' | 'signin'>(() =>
    takeSignInRequest() ? 'signin' : 'create',
  )
  const onRecoveryKey = (k: string, intro: string): void => setKey({ key: k, intro })

  return (
    <>
      {!status && <SyncNotReady />}
      {status && !status.signed_in && (
        <SignedOut onRecoveryKey={onRecoveryKey} initial={initialMode} />
      )}
      {status?.signed_in && <SignedIn status={status} onRecoveryKey={onRecoveryKey} />}
      {key && (
        <RecoveryKeyDialog recoveryKey={key.key} intro={key.intro} onClose={() => setKey(null)} />
      )}
    </>
  )
}
