import { Check, CircleAlert, Info, Undo2, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'

export interface ToastAction {
  label: string
  run: () => void
}

const ICONS = { info: Info, done: Check, undo: Undo2, error: CircleAlert }

/** One short sentence about what just happened, with at most one thing to do. */
interface Line {
  look: 'line'
  text: string
  tone?: keyof typeof ICONS
  action?: ToastAction
}

/** Something that came in. The whole card opens it. */
interface Arrival {
  look: 'arrival'
  picture: ReactNode
  title: string
  text: string
  onOpen: () => void
  /** One more thing to do than opening it, such as joining a call. */
  extra?: ReactNode
}

/** Something to decide on. It waits for an answer, so give it no `ms`. */
interface Card {
  look: 'card'
  picture: ReactNode
  title: string
  text: string | null
  /** A page with more about it. */
  link?: { label: string; href: string }
  action: ToastAction
  busy?: boolean
}

type Props = (Line | Arrival | Card) & {
  /** Goes away by itself after this long. A new `key` starts the time again. */
  ms?: number
  onClose: () => void
}

/**
 * Where toasts of one look show. Always on the page, also without toasts: a screen reader only
 * says what comes into a live region that was there already.
 */
export function Toasts({ look, children }: { look: Props['look']; children: ReactNode }) {
  return (
    <div className={`toasts toasts-${look}`} role="status" aria-live="polite">
      {children}
    </div>
  )
}

/**
 * Every message that floats over the page and takes no focus. For one sentence use `showToast` of
 * the store; it has one place, so a new one replaces the one before.
 */
export function Toast(props: Props) {
  const { look, ms, onClose } = props
  // Somebody on their way to it must not lose it: with the pointer or the focus on it, it stays.
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (held || ms === undefined) return
    const timer = setTimeout(onClose, ms)
    return () => clearTimeout(timer)
  }, [held, ms, onClose])
  return (
    <div
      className={`toast toast-${look}${look === 'line' ? ` ${props.tone ?? 'info'}` : ''}`}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      {look === 'line' ? (
        <LineBody {...props} />
      ) : look === 'arrival' ? (
        <ArrivalBody {...props} />
      ) : (
        <CardBody {...props} />
      )}
    </div>
  )
}

function Dismiss({ onClick, small }: { onClick: () => void; small?: boolean }) {
  return (
    <button
      type="button"
      className={small ? 'icon-btn small' : 'icon-btn'}
      aria-label="Dismiss"
      onClick={onClick}
    >
      <X size={16} aria-hidden="true" />
    </button>
  )
}

function LineBody({ text, tone = 'info', action, onClose }: Line & { onClose: () => void }) {
  const Icon = ICONS[tone]
  return (
    <>
      <Icon size={18} aria-hidden="true" />
      <span>{text}</span>
      {action && (
        <button
          type="button"
          className="toast-do"
          onClick={() => {
            // First, because the action may show a toast of its own.
            onClose()
            action.run()
          }}
        >
          {action.label}
        </button>
      )}
      <Dismiss onClick={onClose} small />
    </>
  )
}

function ArrivalBody({
  picture,
  title,
  text,
  onOpen,
  extra,
  onClose,
}: Arrival & { onClose: () => void }) {
  return (
    <>
      <button type="button" className="toast-open" onClick={onOpen}>
        {picture}
        <span className="toast-text">
          <b className="truncate">{title}</b>
          <span>{text}</span>
        </span>
      </button>
      {extra}
      <Dismiss onClick={onClose} />
    </>
  )
}

function CardBody(props: Card & { onClose: () => void }) {
  const { picture, title, text, link, action, busy = false, onClose } = props
  return (
    <>
      <div className="toast-head">
        {picture}
        <div className="toast-text">
          <b>{title}</b>
          <span>{text}</span>
          {link && (
            <a href={link.href} target="_blank" rel="noreferrer">
              {link.label}
            </a>
          )}
        </div>
      </div>
      <div className="toast-actions">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Later
        </button>
        <button type="button" className="btn primary" disabled={busy} onClick={action.run}>
          {busy && <span className="spinner" aria-hidden="true" />}
          {action.label}
        </button>
      </div>
    </>
  )
}
