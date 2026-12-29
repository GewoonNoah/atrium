import { useEffect, useRef, type PointerEvent, type ReactNode } from 'react'
import { usePhone } from '@/hooks/useNarrow'
import { usePullDown } from '@/hooks/usePullDown'
import { tabStops, trapTab } from '@/lib/focusTrap'

interface Props {
  label: string
  width: number
  onClose: () => void
  children: ReactNode
}

/** What a finger can pull a dialog down by, and what in there is for a tap. */
const PULL_BY = '.dialog-grip, .dlg-head'
const TAPPED = 'a, button, input, textarea, select, label, [contenteditable]'

/**
 * Modal layer: traps Tab, closes on Escape or a click outside, gives focus back afterwards. On a
 * phone it comes from the bottom, and pulling its top down closes it too.
 */
export function Dialog({ label, width, onClose, children }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const phone = usePhone()
  const { onPointerDown, ...pull } = usePullDown(ref, () => {
    onClose()
    // Some stay open, such as while they send: those go back to their place.
    requestAnimationFrame(() => {
      if (ref.current) ref.current.style.translate = 'none'
    })
  })
  const startPull = (event: PointerEvent): void => {
    const target = event.target as HTMLElement
    // A dialog or menu that this one opened is not part of it.
    if (!event.isPrimary || event.button !== 0 || target.closest('.dialog') !== ref.current) return
    if (target.closest(PULL_BY) && !target.closest(TAPPED)) onPointerDown(event)
  }

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    const el = ref.current
    if (el && !el.contains(document.activeElement)) {
      // With nothing to focus the dialog itself takes it, or Escape and Tab would go to the page behind it.
      ;(el.querySelector<HTMLElement>('[data-autofocus]') ?? tabStops(el)[0] ?? el).focus()
    }
    return () => {
      // The opener may be gone (a menu that closed); then the page keeps focus.
      if (before?.isConnected) before.focus({ preventScroll: true })
    }
  }, [])

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      onClose()
      return
    }
    trapTab(event, ref.current)
  }

  return (
    <div className="scrim" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        style={{ maxWidth: width }}
        onKeyDown={onKeyDown}
        {...(phone && { ...pull, onPointerDown: startPull })}
      >
        {phone && <div className="dialog-grip" aria-hidden="true" />}
        {children}
      </div>
    </div>
  )
}
