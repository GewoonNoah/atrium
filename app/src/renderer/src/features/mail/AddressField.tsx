import { ArrowRight, Copy, Pencil, X } from 'lucide-react'
import { useId, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react'
import type { MailAddress } from '@/api/mail'
import { isComposing } from '@/lib/keys'
import { addPeople, formatAddress, matchPeople, parseAddresses, personName } from '@/lib/mail'
import { copyText } from '../messageActions'
import { Floating } from '../thread-parts/Floating'
import { MailFace } from './MailFace'

interface Props {
  label: string
  people: MailAddress[]
  /** What is typed and not a chip yet. The composer holds it, so sending counts it too. */
  text: string
  known: readonly MailAddress[]
  autoFocus?: boolean
  onChange: (people: MailAddress[]) => void
  onText: (text: string) => void
  /** The other fields that somebody can go to. */
  moves?: { label: string; run: (person: MailAddress) => void }[]
}

export function AddressField({
  label,
  people,
  text,
  known,
  autoFocus,
  onChange,
  onText,
  moves = [],
}: Props) {
  const id = useId()
  const [focused, setFocused] = useState(false)
  const [active, setActive] = useState(0)
  const [menu, setMenu] = useState<{ el: HTMLElement; person: MailAddress } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const found = focused ? matchPeople(known, text, people) : []
  const chosen = found[Math.min(active, found.length - 1)]

  const add = (more: MailAddress[], rest = ''): void => {
    if (more.length > 0) onChange(addPeople(people, more))
    onText(rest)
    setActive(0)
  }
  /** Turns what is typed into chips; what is no address stays to be corrected. */
  const absorb = (value = text): boolean => {
    const { people: more, rest } = parseAddresses(value)
    if (more.length === 0) return false
    add(more, rest)
    return true
  }

  const without = (p: MailAddress): MailAddress[] => people.filter((x) => x.email !== p.email)
  /** Puts somebody back as text, after what was still being typed. */
  const edit = (p: MailAddress): void => {
    const { people: more, rest } = parseAddresses(text)
    onChange(addPeople(without(p), more))
    onText(rest ? `${rest}, ${formatAddress(p)}` : formatAddress(p))
    // The menu gives the focus back to a button that is gone by then.
    requestAnimationFrame(() => input.current?.focus())
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (isComposing(e.nativeEvent)) return
    if (e.key === 'Backspace' && !text && people.length > 0) {
      e.preventDefault()
      onChange(people.slice(0, -1))
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && found.length > 0) {
      e.preventDefault()
      setActive((active + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length)
    } else if (e.key === 'Escape' && found.length > 0) {
      e.stopPropagation()
      setFocused(false)
    } else if ((e.key === 'Enter' && !e.ctrlKey && !e.metaKey) || e.key === 'Tab') {
      if (!text.trim()) return
      // A whole address is what someone means, also when a suggestion starts with it.
      if (absorb()) e.preventDefault()
      else if (chosen) {
        e.preventDefault()
        add([chosen])
      } else if (e.key === 'Enter') e.preventDefault()
    }
  }

  const onPaste = (e: ClipboardEvent): void => {
    const { people: more, rest } = parseAddresses(e.clipboardData.getData('text'))
    if (more.length === 0) return
    e.preventDefault()
    add(more, rest)
  }

  return (
    <div
      className="mail-field addresses"
      onClick={(e) => {
        if (e.target === e.currentTarget) e.currentTarget.querySelector('input')?.focus()
      }}
    >
      <label htmlFor={id}>{label}</label>
      {people.map((p) => (
        <span key={p.email} className="mail-chip" title={formatAddress(p)}>
          <button
            type="button"
            className="mail-chip-name truncate"
            aria-haspopup="true"
            aria-expanded={menu?.person === p}
            onClick={(e) => setMenu(menu?.person === p ? null : { el: e.currentTarget, person: p })}
          >
            <bdi>{personName(p)}</bdi>
          </button>
          <button
            type="button"
            aria-label={`Remove ${personName(p)}`}
            onClick={() => onChange(without(p))}
          >
            <X size={12} />
          </button>
        </span>
      ))}
      {menu && (
        <Floating
          anchor={{ el: menu.el }}
          label={formatAddress(menu.person)}
          className="float-menu"
          onClose={() => setMenu(null)}
        >
          {[
            { label: 'Edit address', icon: Pencil, run: edit },
            ...moves.map((m) => ({ ...m, icon: ArrowRight })),
            { label: 'Copy address', icon: Copy, run: (p: MailAddress) => copyText(p.email) },
            { label: 'Remove', icon: X, run: (p: MailAddress) => onChange(without(p)) },
          ].map(({ label, icon: Icon, run }) => (
            <button
              key={label}
              type="button"
              className="menu-item"
              onClick={() => {
                setMenu(null)
                run(menu.person)
              }}
            >
              <Icon size={15} aria-hidden="true" /> <span>{label}</span>
            </button>
          ))}
        </Floating>
      )}
      <input
        ref={input}
        id={id}
        type="text"
        role="combobox"
        aria-expanded={found.length > 0}
        aria-controls={`${id}-found`}
        aria-activedescendant={chosen ? `${id}-${found.indexOf(chosen)}` : undefined}
        autoComplete="off"
        spellCheck={false}
        autoFocus={autoFocus}
        value={text}
        onChange={(e) => {
          setFocused(true)
          setActive(0)
          const value = e.target.value
          if (!/[,;]$/.test(value) || !absorb(value)) onText(value)
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false)
          absorb()
        }}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
      />
      {found.length > 0 && (
        <ul
          className="mail-suggest menu"
          id={`${id}-found`}
          role="listbox"
          aria-label="Suggestions"
        >
          {found.map((p, i) => (
            <li
              key={p.email}
              id={`${id}-${i}`}
              role="option"
              aria-selected={p === chosen}
              // Before the field loses focus.
              onPointerDown={(e) => {
                e.preventDefault()
                add([p])
              }}
              onPointerMove={() => setActive(i)}
            >
              <MailFace who={p} size={24} />
              <b className="truncate">{personName(p)}</b>
              {p.name && <span className="truncate">{p.email}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
