import { useState, type ReactNode } from 'react'

/** Text that its writer covered. A press shows it, and another press covers it again. */
export function Spoiler({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const toggle = (e: { target: EventTarget; stopPropagation: () => void }): void => {
    // A link in the text that is open is a link.
    if (open && e.target instanceof Element && e.target.closest('a')) return
    e.stopPropagation()
    setOpen((o) => !o)
  }
  return (
    <span
      className="spoiler"
      role="button"
      tabIndex={0}
      data-open={open || undefined}
      aria-label={open ? undefined : 'Hidden text. Press to read it.'}
      title={open ? undefined : 'Press to read it'}
      onClick={toggle}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        toggle(e)
      }}
    >
      <span aria-hidden={!open}>{children}</span>
    </span>
  )
}
