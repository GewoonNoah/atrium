import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useDismiss } from '@/hooks/useDismiss'
import { usePhone } from '@/hooks/useNarrow'
import { BottomSheet } from './BottomSheet'

interface TriggerProps {
  'aria-expanded': boolean
  'aria-haspopup': 'menu'
  onClick: () => void
}

interface Props {
  trigger: (props: TriggerProps, open: boolean) => ReactNode
  children: (close: () => void) => ReactNode
  side?: 'top' | 'bottom'
  align?: 'start' | 'end'
  label: string
  className?: string
}

const EDGE = 8

/** A button with a small menu. Arrow keys move between items, Escape returns focus. It opens
 * on the other side when there is no room, so it never ends up outside the window. On a phone it
 * comes up from the bottom. */
export function Popover({
  trigger,
  children,
  side = 'bottom',
  align = 'end',
  label,
  className,
}: Props) {
  const [open, setOpen] = useState(false)
  const [placed, setPlaced] = useState({ side, align })
  const phone = usePhone()
  const root = useRef<HTMLSpanElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const close = useCallback(() => {
    setOpen(false)
    if (menu.current?.contains(document.activeElement))
      root.current?.querySelector('button')?.focus()
  }, [])
  useDismiss(root, open && !phone, close)

  useLayoutEffect(() => {
    if (!open || !menu.current || !root.current) return
    const box = menu.current.getBoundingClientRect()
    const anchor = root.current.getBoundingClientRect()
    let nextSide = side
    let nextAlign = align
    if (
      side === 'bottom' &&
      box.bottom > window.innerHeight - EDGE &&
      anchor.top - box.height > EDGE
    )
      nextSide = 'top'
    if (side === 'top' && box.top < EDGE && anchor.bottom + box.height < window.innerHeight - EDGE)
      nextSide = 'bottom'
    if (align === 'end' && box.left < EDGE) nextAlign = 'start'
    if (align === 'start' && box.right > window.innerWidth - EDGE) nextAlign = 'end'
    setPlaced({ side: nextSide, align: nextAlign })
  }, [open, side, align])

  useEffect(() => {
    if (open)
      menu.current
        ?.querySelector<HTMLElement>('button:not(:disabled)')
        ?.focus({ preventScroll: true })
  }, [open])

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])]
    const index = items.indexOf(document.activeElement as HTMLElement)
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
    items[next]?.focus()
  }

  return (
    <span className="popover" ref={root}>
      {trigger(
        {
          'aria-expanded': open,
          'aria-haspopup': 'menu',
          onClick: () => {
            setPlaced({ side, align })
            setOpen((o) => !o)
          },
        },
        open,
      )}
      {open && phone && (
        <BottomSheet label={label} className={className} onClose={close}>
          {children(close)}
        </BottomSheet>
      )}
      {open && !phone && (
        <div
          ref={menu}
          role="group"
          aria-label={label}
          className={`menu ${placed.side} ${placed.align} ${className ?? ''}`}
          onKeyDown={onKeyDown}
        >
          {children(close)}
        </div>
      )}
    </span>
  )
}
