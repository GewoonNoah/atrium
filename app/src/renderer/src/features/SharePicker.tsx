import { AppWindow, Monitor } from 'lucide-react'
import type { ShareSource } from '@shared/ipc'
import type { Choice } from '@/calls/share'
import { Modal } from './dialogs/kit'

/** Which screen or window to share in a call, on systems that do not ask that themselves. */
export function SharePicker({ choice }: { choice: Choice }) {
  const { sources, pick } = choice
  const screens = sources.filter((s) => s.kind === 'screen')
  const nameOf = (s: ShareSource): string =>
    s.kind === 'window'
      ? s.name
      : screens.length > 1
        ? `Screen ${screens.indexOf(s) + 1}`
        : 'Whole screen'
  return (
    <Modal
      label="Share your screen"
      title="Share your screen"
      sub="The other person sees everything on what you pick, also notifications."
      width={640}
      onClose={() => pick(null)}
      foot={
        <button type="button" className="btn" onClick={() => pick(null)}>
          Cancel
        </button>
      }
    >
      {sources.length === 0 && <p>There is nothing to share</p>}
      <div className="share-list">
        {sources.map((s) => (
          <button key={s.id} type="button" className="share-source" onClick={() => pick(s.id)}>
            <span className="share-picture">
              {s.picture ? (
                <img src={s.picture} alt="" />
              ) : s.kind === 'screen' ? (
                <Monitor size={28} aria-hidden="true" />
              ) : (
                <AppWindow size={28} aria-hidden="true" />
              )}
            </span>
            <span className="truncate">{nameOf(s)}</span>
          </button>
        ))}
      </div>
    </Modal>
  )
}
