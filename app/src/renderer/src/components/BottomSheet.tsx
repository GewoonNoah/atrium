import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from '@/store'

interface Props {
  label: string
  onClose: () => void
  className?: string
  onKeyDown?: (event: KeyboardEvent) => void
  children: ReactNode
}

/** This far down, or a flick, closes it. */
const CLOSE_AT = 90
const FLICK = 0.5

/**
 * What a menu is on a phone: a panel from the bottom, where the thumb is. It closes with a tap
 * beside it, by pulling it down, with Escape and with the Back button (`sheet` in the store).
 */
export function BottomSheet({ label, onClose, className = '', onKeyDown, children }: Props) {
  const panel = useRef<HTMLDivElement>(null)
  const pull = useRef<{ y: number; at: number } | null>(null)
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  })

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    const mine = (): void => close.current()
    useStore.setState({ sheet: mine })
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      mine()
    }
    document.addEventListener('keydown', onKey, true)
    // The panel itself: a focused item would look picked, and a field would bring the keyboard.
    panel.current?.focus({ preventScroll: true })
    return () => {
      document.removeEventListener('keydown', onKey, true)
      if (useStore.getState().sheet === mine) useStore.setState({ sheet: null })
      if (before?.isConnected) before.focus({ preventScroll: true })
    }
  }, [])

  const move = (y: number): void => {
    panel.current?.style.setProperty('translate', y > 0 ? `0 ${y}px` : 'none')
  }
  const onDown = (event: PointerEvent): void => {
    pull.current = { y: event.clientY, at: event.timeStamp }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const onMove = (event: PointerEvent): void => {
    if (pull.current) move(event.clientY - pull.current.y)
  }
  const onUp = (event: PointerEvent): void => {
    if (!pull.current) return
    const far = event.clientY - pull.current.y
    const speed = far / Math.max(1, event.timeStamp - pull.current.at)
    pull.current = null
    if (far > CLOSE_AT || (far > 24 && speed > FLICK)) close.current()
    else move(0)
  }
  const onCancel = (): void => {
    pull.current = null
    move(0)
  }

  return createPortal(
    <div className="bottom-sheet" onContextMenu={(e) => e.preventDefault()}>
      <div className="bottom-sheet-scrim" aria-hidden="true" onClick={() => close.current()} />
      <div
        ref={panel}
        className="bottom-sheet-panel"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <div
          className="bottom-sheet-grip"
          aria-hidden="true"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onCancel}
        />
        <div className={`bottom-sheet-body scroll ${className}`}>{children}</div>
      </div>
    </div>,
    document.body,
  )
}
