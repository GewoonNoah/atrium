import { Tick } from '@/components/Tick'
import type { LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Mailbox, MailMessage } from '@/api/mail'
import { useNow } from '@/hooks/useNow'
import { personName } from '@/lib/mail'
import { formatRelative } from '@/lib/time'
import { useStore } from '@/store'
import { errorMessage } from '../../dialogs/kit'
import { BackToBoxes } from '../BackToBoxes'
import { BoxTag } from '../BoxMark'
import { CodeChip } from '../CodeChip'
import { MailFace } from '../MailFace'

export interface MailData<T> {
  data: T | null
  error: string | null
  reload: () => void
}

/**
 * What a page shows, from the core. It is read when the page opens and when something changed; what
 * is on screen stays until the new answer is there.
 */
export function useMailData<T>(load: () => Promise<T>, key = ''): MailData<T> {
  const version = useStore((s) => s.mail.version)
  const [again, setAgain] = useState(0)
  const [state, setState] = useState<{ key: string; data: T | null; error: string | null }>({
    key,
    data: null,
    error: null,
  })
  const loader = useRef(load)
  useEffect(() => {
    loader.current = load
  })
  useEffect(() => {
    let live = true
    loader.current().then(
      (data) => live && setState({ key, data, error: null }),
      (e: unknown) =>
        live && setState((old) => ({ key, data: old.data, error: errorMessage(e, FAILED) })),
    )
    return () => {
      live = false
    }
  }, [key, version, again])
  return { data: state.data, error: state.error, reload: () => setAgain((n) => n + 1) }
}

const FAILED = 'This could not be loaded'

export function Page({
  title,
  sub,
  actions,
  className,
  children,
}: {
  title: string
  sub?: ReactNode
  actions?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <section className={`mail-page scroll${className ? ` ${className}` : ''}`} aria-label={title}>
      <div className="mail-page-in">
        <header className="mail-page-head">
          <BackToBoxes />
          <div>
            <h1>{title}</h1>
            {sub && <p>{sub}</p>}
          </div>
          {actions}
        </header>
        {children}
      </div>
    </section>
  )
}

/** The states before there is something to show; null when there is. */
export function PageState<T>({ from, empty }: { from: MailData<T>; empty?: ReactNode }) {
  if (from.data === null && from.error)
    return (
      <div className="empty">
        <h2>{from.error}</h2>
        <button className="btn" onClick={from.reload}>
          Try again
        </button>
      </div>
    )
  if (from.data === null)
    return <span className="spinner mail-page-wait" role="status" aria-label="Loading" />
  if (Array.isArray(from.data) && from.data.length === 0 && empty)
    return <div className="empty">{empty}</div>
  return null
}

export function Section({
  title,
  id,
  action,
  children,
}: {
  title: string
  /** For a button that goes to it. */
  id?: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="mail-section" id={id}>
      <header>
        <h2>{title}</h2>
        {action}
      </header>
      {children}
    </section>
  )
}

/** The mailbox something belongs to, but only when there are several. */
export function useBoxOf(id: string): Mailbox | null {
  return useStore((s) =>
    s.mail.boxes.length > 1 ? (s.mail.boxes.find((b) => b.id === id) ?? null) : null,
  )
}

/** One line of a page: somebody or something on the left, buttons on the right. */
export function Line({
  at,
  mark,
  title,
  sub,
  time,
  box,
  warn,
  onOpen,
  children,
  mail,
}: {
  /** The time in front, in a list that follows the day. */
  at?: string
  mark?: ReactNode
  title: ReactNode
  sub?: ReactNode
  time?: string
  box?: string
  warn?: boolean
  onOpen?: () => void
  children?: ReactNode
  /** The id of the mail it is about, for the keys. */
  mail?: string
}) {
  const own = useBoxOf(box ?? '')
  const text = (
    <>
      {at && <span className="mail-line-at">{at}</span>}
      {mark}
      <span className="mail-line-text">
        <span className="mail-line-top">
          <b className="truncate" dir="auto">
            {title}
          </b>
          {own && <BoxTag box={own} />}
        </span>
        {sub && <span className={`mail-line-sub${warn ? ' warn' : ''}`}>{sub}</span>}
      </span>
      {time && <span className="mail-line-time">{time}</span>}
    </>
  )
  return (
    <li className="mail-line">
      {onOpen ? (
        <button className="mail-line-main" data-mail={mail} data-line onClick={onOpen}>
          {text}
        </button>
      ) : (
        <div className="mail-line-main">{text}</div>
      )}
      {children && <span className="mail-line-tools">{children}</span>}
    </li>
  )
}

/** A mail on a page. It disappears at once when it is archived, moved or put off. */
export function MailLine({
  m,
  at,
  time,
  children,
}: {
  m: MailMessage
  at?: string
  time?: string
  children?: ReactNode
}) {
  const now = useNow()
  const gone = useStore((s) => s.mail.leaving.includes(m.id))
  const unread = useStore((s) => s.mail.messages[m.id]?.unread ?? m.unread)
  if (gone) return null
  return (
    <Line
      mail={m.id}
      at={at}
      mark={
        <span className="row-face">
          {unread && <span className="mail-dot" role="img" aria-label="Unread" />}
          <MailFace who={m.from} size={34} mail={m} />
        </span>
      }
      title={<bdi>{personName(m.from)}</bdi>}
      sub={
        <>
          <span className="mail-line-subject">{m.subject || 'No subject'}</span>
          {m.snippet && <span className="mail-line-snippet"> · {m.snippet}</span>}
        </>
      }
      time={time ?? (at ? undefined : formatRelative(m.date, now))}
      box={m.mailbox_id}
      onOpen={() => useStore.getState().openMessageMail(m.id)}
    >
      <CodeChip id={m.id} />
      {children}
    </Line>
  )
}

export function LineTool({
  icon: Icon,
  label,
  disabled,
  onClick,
}: {
  icon: LucideIcon
  label: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      className="icon-btn small"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon size={16} aria-hidden="true" />
      <Tick />
    </button>
  )
}

/** Runs something from a button on a page and says it when that did not work. */
export function attempt(work: Promise<unknown>, done?: string): void {
  const { showToast } = useStore.getState()
  work.then(
    () => done && showToast(done, { tone: 'done' }),
    (e: unknown) => showToast(errorMessage(e), { tone: 'error' }),
  )
}
