import { useStore } from '@/store'
import { askForSignIn, useSyncStatus } from './syncState'

/**
 * A small card for the first-run screen: someone who already uses Atrium on another
 * computer can sign in instead of starting from nothing. Shows nothing when the
 * person is signed in, or when this core has no sync.
 */
export function SyncWelcome() {
  const status = useSyncStatus()
  if (!status || status.signed_in) return null
  return (
    <div className="sync-welcome">
      <div>
        <b>Already use Atrium on another computer?</b>
        <span>
          Sign in to bring your settings, labels and mailboxes here, and your chats if they are in
          the cloud. This is optional.
        </span>
      </div>
      <button
        className="btn"
        type="button"
        onClick={() => {
          askForSignIn()
          useStore.getState().openSettings('sync')
        }}
      >
        Sign in
      </button>
    </div>
  )
}
