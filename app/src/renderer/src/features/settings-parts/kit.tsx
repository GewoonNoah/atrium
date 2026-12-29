import { Tick } from '@/components/Tick'
import { splitHint } from '@/lib/hint'
import { td } from '@/lib/i18n'
import { isWebVersion } from '@/lib/web'
import {
  AudioLines,
  Bell,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Cloud,
  Info,
  Keyboard,
  ListFilter,
  Lock,
  Monitor,
  Palette,
  PenLine,
  RefreshCw,
  Sparkles,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useId, useState, type ReactNode } from 'react'
import type { SettingsSection } from '@/store/types'

/** What the search finds. Every `id` is also the id of a row on its page. */
export interface SettingEntry {
  id: string
  section: SettingsSection
  title: string
  words?: string
}

export const SECTION_TITLES: Record<SettingsSection, string> = {
  accounts: 'Accounts',
  sync: 'Account and sync',
  cloud: 'Cloud and browser',
  appearance: 'Appearance',
  privacy: 'Privacy',
  notifications: 'Notifications',
  writing: 'Writing',
  rules: 'Labels and rules',
  shortcuts: 'Actions and shortcuts',
  handsfree: 'Hands-free',
  extras: 'AI and speech',
  system: 'System',
  about: 'About',
}

export const SECTION_ICONS: Record<SettingsSection, LucideIcon> = {
  accounts: Users,
  sync: RefreshCw,
  cloud: Cloud,
  appearance: Palette,
  privacy: Lock,
  notifications: Bell,
  writing: PenLine,
  rules: ListFilter,
  shortcuts: Keyboard,
  handsfree: AudioLines,
  extras: Sparkles,
  system: Monitor,
  about: Info,
}

/** One line under the title of a page: what you find there. */
export const SECTION_HINTS: Partial<Record<SettingsSection, string>> = {
  accounts: 'The networks you chat on.',
  sync: 'Optional: the same settings and labels on all your computers.',
  cloud: 'Where your chats run, and where else you can open them.',
  appearance: 'Colours, sizes and layout. You see every change at once.',
  privacy: 'What others can see about you.',
  notifications: 'When Atrium asks for your attention, and how.',
  writing: 'The message field, text you use often and GIFs.',
  rules: 'Sort your chats, by hand or automatically.',
  shortcuts: 'What a click, a swipe or a key does to a message or a chat.',
  handsfree: isWebVersion
    ? 'Hear your messages and answer them by voice.'
    : 'Do everything by voice: at your computer, on your phone, and with Siri on AirPods and Apple Watch.',
  extras: 'Voice messages as text, help from AI, and agents. Optional and off by default.',
  system: 'Startup, language, backups and storage.',
}

/** An explanation. A brief one shows its first sentence, and the rest after a click on More.
 * Not for what people must know before they choose, such as who gets to see something. */
export function Hint({ text, brief }: { text: ReactNode; brief?: boolean }) {
  const [open, setOpen] = useState(false)
  const [first, rest] = brief && typeof text === 'string' ? splitHint(text) : [text, '']
  if (!rest) return <span>{first}</span>
  return (
    <span>
      {open ? text : first}{' '}
      <button
        type="button"
        className="hint-more"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {open ? 'Show less' : 'More'}
      </button>
    </span>
  )
}

/** A part of a page that is closed until you click it. Several under each other are one list.
 * The search opens it. */
export function Fold({
  id,
  title,
  summary,
  className = '',
  children,
}: {
  id?: string
  title?: string
  /** What is in it or how it is set now, to know without opening it. */
  summary?: string
  className?: string
  children: ReactNode
}) {
  return (
    <details className={`sgroup ${className}`} id={id ? `s-${id}` : undefined}>
      <summary>
        <ChevronRight size={16} aria-hidden="true" />
        <h3>{title}</h3>
        {summary && <span className="truncate">{summary}</span>}
      </summary>
      {children}
    </details>
  )
}

export function Group({
  title,
  hint,
  fold,
  summary,
  children,
}: {
  title?: string
  hint?: string
  /** Closed until you click the title: for what few people change. */
  fold?: boolean
  /** Beside the title of a closed group. */
  summary?: string
  children: ReactNode
}) {
  if (fold)
    return (
      <Fold title={title} summary={summary}>
        {hint && <p className="fine">{hint}</p>}
        <div className="srows">{children}</div>
      </Fold>
    )
  return (
    <section className="sgroup">
      {title && <h3>{title}</h3>}
      {hint && <p className="fine">{hint}</p>}
      <div className="srows">{children}</div>
    </section>
  )
}

interface RowProps {
  id?: string
  title: string
  hint?: ReactNode
  /** Only the first sentence of the hint shows, until you ask for more. */
  brief?: boolean
  children?: ReactNode
  /** Puts the control under the text, for wide controls. */
  stacked?: boolean
}

export function Row({ id, title, hint, brief, children, stacked }: RowProps) {
  return (
    <div className={`srow${stacked ? ' stacked' : ''}`} id={id ? `s-${id}` : undefined}>
      <div className="srow-text">
        <b>{title}</b>
        {hint && <Hint text={hint} brief={brief} />}
      </div>
      {children && <div className="srow-control">{children}</div>}
    </div>
  )
}

/** A row that opens to show more under it. The search opens it too. */
export function FoldRow({
  id,
  title,
  hint,
  children,
}: {
  id?: string
  title: ReactNode
  hint?: ReactNode
  children: ReactNode
}) {
  return (
    <details className="sfold" id={id ? `s-${id}` : undefined}>
      <summary className="srow">
        <span className="srow-text">
          <b>{title}</b>
          {hint && <span>{hint}</span>}
        </span>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      <div className="sfold-body">{children}</div>
    </details>
  )
}

export function Switch({
  id,
  title,
  hint,
  brief,
  checked,
  disabled,
  onChange,
}: {
  id?: string
  title: string
  hint?: ReactNode
  brief?: boolean
  checked: boolean
  disabled?: boolean
  onChange: (value: boolean) => void
}) {
  // A label belongs to the first control in it, which can be the More of the hint.
  const input = useId()
  return (
    <label className="srow toggle" id={id ? `s-${id}` : undefined} htmlFor={input}>
      <span className="srow-text">
        <b>{title}</b>
        {hint && <Hint text={hint} brief={brief} />}
      </span>
      <input
        id={input}
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <Tick />
    </label>
  )
}

export function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
        >
          {o.label}
          <Tick />
        </button>
      ))}
    </div>
  )
}

export function Problem({ text }: { text: string }) {
  return (
    <p className="sproblem" role="alert">
      <CircleAlert size={14} aria-hidden="true" /> {td(text)}
    </p>
  )
}

/** A text setting that saves on Enter or when you leave the field. */
export function TextSetting({
  id,
  title,
  hint,
  value,
  placeholder,
  validate,
  onCommit,
  type = 'text',
}: {
  id?: string
  title: string
  hint?: ReactNode
  value: string
  placeholder?: string
  validate?: (value: string) => string | null
  onCommit: (value: string) => void
  type?: string
}) {
  const [text, setText] = useState(value)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setText(value), [value])
  const commit = (): void => {
    const next = text.trim()
    if (next === value) return setError(null)
    const problem = validate?.(next) ?? null
    setError(problem)
    if (!problem) onCommit(next)
  }
  return (
    <Row id={id} title={title} hint={hint}>
      <input
        className="input field"
        type={type}
        value={text}
        placeholder={placeholder}
        spellCheck={false}
        aria-invalid={!!error}
        aria-label={title}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), commit())}
      />
      {error && <Problem text={error} />}
    </Row>
  )
}

export const hasBridge = (name: keyof NonNullable<typeof window.atrium>): boolean =>
  typeof window.atrium?.[name] === 'function'
