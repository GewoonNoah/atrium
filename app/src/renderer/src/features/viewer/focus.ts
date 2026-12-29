import { useEffect, useRef, type KeyboardEvent, type RefObject } from 'react'

const FOCUSABLE =
  'button:not(:disabled), a[href], input, video[controls], audio[controls], iframe, [tabindex="0"]'

/** Takes focus while the viewer is open and gives it back afterwards. */
export function useViewerFocus(): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    ref.current?.focus()
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true })
    }
  }, [])
  return ref
}

/** Keeps Tab inside the viewer. */
export function trapTab(event: KeyboardEvent, root: HTMLElement | null): void {
  const nodes = [...(root?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])]
  const first = nodes[0]
  const last = nodes.at(-1)
  if (event.shiftKey && (document.activeElement === first || document.activeElement === root)) {
    event.preventDefault()
    last?.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first?.focus()
  }
}
