import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { BottomSheet } from '@/components/BottomSheet'
import { usePhone } from '@/hooks/useNarrow'
import { isTouch } from '@/lib/screen'
import { clamp } from './format'

export type Anchor = { el: HTMLElement } | { x: number; y: number }

interface Props {
  anchor: Anchor
  label: string
  onClose: () => void
  className?: string
  /** Where to open relative to an element anchor. */
  side?: 'top' | 'bottom'
  align?: 'start' | 'end'
  children: ReactNode
}

const GAP = 6
const EDGE = 8
const FOCUSABLE = 'button:not(:disabled), input:not(:disabled)'

/**
 * A menu or panel that floats above everything else, so a scrolling list never clips it.
 * It closes on an outside press, Escape or scrolling, and gives focus back. On a phone it comes up
 * from the bottom instead.
 */
export function Floating(props: Props) {
  if (usePhone())
    return (
      <BottomSheet label={props.label} className={props.className} onClose={props.onClose}>
        {props.children}
      </BottomSheet>
    )
  return <FloatingPanel {...props} />
}

function FloatingPanel({
  anchor,
  label,
  onClose,
  className,
  side,
  align = 'start',
  children,
}: Props) {
  const panel = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  const [resized, setResized] = useState(0)
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  })

  useLayoutEffect(() => {
    const el = panel.current
    if (!el) return
    const { width, height } = el.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    let left: number
    let top: number
    if ('el' in anchor) {
      const r = anchor.el.getBoundingClientRect()
      left = align === 'end' ? r.right - width : r.left
      const below = r.bottom + GAP
      const above = r.top - GAP - height
      const preferTop = side === 'top'
      const fitsBelow = below + height <= vh - EDGE
      const fitsAbove = above >= EDGE
      top = (preferTop ? fitsAbove || !fitsBelow : !fitsBelow && fitsAbove) ? above : below
    } else {
      left = anchor.x
      top = anchor.y
    }
    setPlace({
      left: clamp(left, EDGE, Math.max(EDGE, vw - width - EDGE)),
      top: clamp(top, EDGE, Math.max(EDGE, vh - height - EDGE)),
    })
  }, [anchor, align, side, resized])

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    const ignored = 'el' in anchor ? anchor.el : null
    const onPointer = (event: PointerEvent): void => {
      const target = event.target as Node
      if (panel.current?.contains(target) || ignored?.contains(target)) return
      close.current()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      close.current()
    }
    const onScroll = (event: Event): void => {
      if (!panel.current?.contains(event.target as Node)) close.current()
    }
    const onBlur = (): void => close.current()
    // On a phone the size also changes when its keyboard comes up, for a field in here.
    const onResize = (): void => (isTouch() ? setResized((n) => n + 1) : close.current())
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('blur', onBlur)
      if (before?.isConnected) before.focus({ preventScroll: true })
    }
    // The anchor only matters at the moment of opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!place) return
    const el = panel.current
    if (!el || el.contains(document.activeElement)) return // Not into a field with an on-screen keyboard: that would cover the panel itself.
    ;(isTouch()
      ? el.querySelector<HTMLElement>('button:not(:disabled)')
      : (el.querySelector<HTMLElement>('[data-autofocus]') ??
        el.querySelector<HTMLElement>(FOCUSABLE))
    )?.focus({ preventScroll: true })
  }, [place])

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const active = document.activeElement
    if (active instanceof HTMLInputElement) return
    const items = [
      ...(panel.current?.querySelectorAll<HTMLElement>('.menu-item:not(:disabled)') ?? []),
    ]
    if (items.length === 0) return
    event.preventDefault()
    const index = items.indexOf(active as HTMLElement)
    const step = event.key === 'ArrowDown' ? 1 : -1
    items[(index + step + items.length) % items.length]?.focus()
  }

  return createPortal(
    <div
      ref={panel}
      role="group"
      aria-label={label}
      className={`float ${className ?? ''}`}
      style={{
        left: place?.left ?? 0,
        top: place?.top ?? 0,
        visibility: place ? 'visible' : 'hidden',
      }}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>,
    document.body,
  )
}
