import { useEffect, useState } from 'react'
import { Closed, OverlayBoundary } from '@/components/ErrorBoundary'
import { later } from '@/lib/later'
import { isPane } from '@/lib/page'
import { useStore } from '@/store'
import { Notices } from './Notices'

const closeDialog = (): void => useStore.setState({ dialog: null })
const closePalette = (): void => useStore.setState({ paletteOpen: false })
const closeViewer = (): void => useStore.setState({ lightbox: null })

// In the order in which people are likely to want them.
const CommandPalette = later(
  () => import('./CommandPalette').then((m) => m.CommandPalette),
  () => <Closed close={closePalette} />,
)
const Viewer = later(
  () => import('./Viewer').then((m) => m.Viewer),
  () => <Closed close={closeViewer} />,
)
const Dialogs = later(
  () => import('./Dialogs').then((m) => m.Dialogs),
  () => <Closed close={closeDialog} />,
)

export function Overlays() {
  // Those of mail have a place of their own, in App.
  const dialog = useStore((s) => s.dialog !== null && !s.dialog.type.startsWith('mail-'))
  const palette = useStore((s) => s.paletteOpen)
  const viewer = useStore((s) => s.lightbox !== null)
  return (
    <>
      {dialog && (
        <OverlayBoundary close={closeDialog}>
          <Dialogs />
        </OverlayBoundary>
      )}
      {palette && (
        <OverlayBoundary close={closePalette}>
          <CommandPalette />
        </OverlayBoundary>
      )}
      {viewer && (
        <OverlayBoundary close={closeViewer}>
          <Viewer />
        </OverlayBoundary>
      )}
      {!isPane && <Notices />}
      <ToastView />
    </>
  )
}

const TOAST_MS = 5000

function ToastView() {
  const toast = useStore((s) => s.toast)
  const { dismissToast } = useStore.getState()
  // Somebody on their way to the button must not lose it: with the pointer or the focus on it, it stays.
  const [held, setHeld] = useState<number | null>(null)
  const stays = !!toast && held === toast.id
  useEffect(() => {
    if (!toast || stays) return
    const timer = setTimeout(dismissToast, TOAST_MS)
    return () => clearTimeout(timer)
  }, [toast, stays, dismissToast])
  const action = toast?.action ?? (toast?.undo && { label: 'Undo', run: toast.undo })
  return (
    <div role="status" aria-live="polite">
      {toast && (
        <div
          key={toast.id}
          className={`toast ${toast.tone}`}
          onPointerEnter={() => setHeld(toast.id)}
          onPointerLeave={() => setHeld(null)}
          onFocus={() => setHeld(toast.id)}
          onBlur={() => setHeld(null)}
        >
          <span>{toast.text}</span>
          {action && (
            <button
              onClick={() => {
                dismissToast()
                action.run()
              }}
            >
              {action.label}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
