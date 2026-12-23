import { Sparkles } from 'lucide-react'
import { useState } from 'react'
import { canLookAround, endSample, startSample } from '@/lib/sample'
import { useStore } from '@/store'

const failed = (): void =>
  useStore.getState().showToast('That did not work. Start Atrium again.', { tone: 'error' })

/** Offers made-up chats to a person who has connected nothing yet. */
export function LookAround() {
  const empty = useStore(
    (s) =>
      s.loaded &&
      !s.sample &&
      s.mail.loaded &&
      s.mail.boxes.length === 0 &&
      Object.keys(s.accounts).length === 0,
  )
  const [busy, setBusy] = useState(false)
  if (!empty || !canLookAround()) return null
  return (
    <button
      className="btn"
      type="button"
      disabled={busy}
      onClick={() => {
        setBusy(true)
        startSample().catch(() => {
          setBusy(false)
          failed()
        })
      }}
    >
      {busy ? (
        <span className="spinner" aria-hidden="true" />
      ) : (
        <Sparkles size={15} aria-hidden="true" />
      )}
      Look around first, with sample chats
    </button>
  )
}

function ConnectOwn() {
  const [busy, setBusy] = useState(false)
  return (
    <button
      className="btn primary"
      type="button"
      disabled={busy}
      onClick={() => {
        setBusy(true)
        endSample(true).catch(() => {
          setBusy(false)
          failed()
        })
      }}
    >
      Connect my own chats
    </button>
  )
}

/** Above everything while the chats are made up, so nobody takes them for real. */
export function SampleBanner() {
  const sample = useStore((s) => s.sample)
  if (!sample) return null
  return (
    <div className="banner sample-banner" role="status">
      <span>These are sample chats. Try anything: nothing is sent to anyone.</span>
      <ConnectOwn />
    </div>
  )
}

/** In place of what only makes sense with accounts of your own. */
export function SampleOnly() {
  return (
    <div className="sample-only">
      <h2>First leave the sample chats</h2>
      <p>
        This works with your own accounts. The sample chats disappear, and what you changed in them
        too.
      </p>
      <ConnectOwn />
    </div>
  )
}
