import { Check, Search } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { getClient } from '@/api/session'
import type { Chat, Person } from '@/api/types'
import { Avatar } from '@/components/Avatar'
import { useNetwork } from '@/components/NetworkBadge'
import { isComposing } from '@/lib/keys'
import { useStore } from '@/store'
import { matches } from '../commands'
import { Empty, ErrorLine, Loading, errorMessage } from './kit'

export interface PeopleState {
  status: 'loading' | 'ready' | 'error'
  people: Person[]
  error: string | null
}

/** Everyone an account can write to. */
export function usePeople(accountId: string | null): PeopleState & { reload: () => void } {
  const [state, setState] = useState<PeopleState>({ status: 'loading', people: [], error: null })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!accountId) return
    let live = true
    setState({ status: 'loading', people: [], error: null })
    getClient()
      .accountPeople(accountId)
      .then((people) => live && setState({ status: 'ready', people, error: null }))
      .catch(
        (e: unknown) =>
          live &&
          setState({
            status: 'error',
            people: [],
            error: errorMessage(e, 'Could not load the list of people.'),
          }),
      )
    return () => {
      live = false
    }
  }, [accountId, attempt])
  const reload = useCallback(() => setAttempt((n) => n + 1), [])
  return { ...state, reload }
}

const SHOWN = 80
const SEARCH_DELAY = 300

/** People the network itself finds by name, beyond the address book. Quiet when it cannot. */
function useRemotePeople(accountId: string | null, query: string): Person[] {
  const [result, setResult] = useState<{ q: string; people: Person[] }>({ q: '', people: [] })
  const q = query.trim()
  useEffect(() => {
    if (!accountId || q.length < 2) return
    let live = true
    const timer = setTimeout(() => {
      getClient()
        .searchPeople(accountId, q)
        .then((people) => live && setResult({ q, people }))
        .catch(() => undefined)
    }, SEARCH_DELAY)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [accountId, q])
  return result.q === q ? result.people : NONE
}
const NONE: Person[] = []

/** Something that can be looked up: a number, an @name or an address. */
export function looksLikeIdentifier(text: string): boolean {
  const t = text.trim()
  return (
    t.length >= 3 &&
    (/^\+?[\d\s()-]{6,}$/.test(t) || /^@\S{2,}$/.test(t) || /^\S+@\S+\.\S+$/.test(t))
  )
}

interface PersonPickerProps {
  /** Where to look for people who are not in the list; null looks nowhere else. */
  accountId: string | null
  people: PeopleState & { reload: () => void }
  placeholder: string
  /** Hides people that cannot be picked, such as members already in the group. */
  exclude?: Set<string>
  selected?: Set<string>
  /** Single mode picks at once; multi mode toggles. */
  mode: 'single' | 'multi'
  onPick: (person: Person) => void
  disabled?: boolean
}

/** Search field and list of people, with a way to look up a number or username. */
export function PersonPicker({
  accountId,
  people,
  placeholder,
  exclude,
  selected,
  mode,
  onPick,
  disabled,
}: PersonPickerProps) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [lookup, setLookup] = useState<{ busy: boolean; error: string | null }>({
    busy: false,
    error: null,
  })
  const [found, setFound] = useState<Person[]>([])
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const remote = useRemotePeople(accountId, query)

  const all = useMemo(() => {
    const seen = new Set<string>()
    return [...found, ...people.people, ...remote].filter(
      (p) => !seen.has(p.id) && !!seen.add(p.id),
    )
  }, [found, people.people, remote])
  const results = useMemo(() => {
    const q = query.trim()
    const digits = q.replace(/\D/g, '')
    return all.filter((p) => {
      if (p.is_me || exclude?.has(p.id)) return false
      if (!q || remote.includes(p)) return true
      return (
        matches(q, p.name) ||
        matches(q, p.handle ?? '') ||
        (digits.length >= 4 && (p.handle ?? '').replace(/\D/g, '').includes(digits))
      )
    })
  }, [all, query, exclude, remote])

  const canLookup = !!accountId && looksLikeIdentifier(query) && results.length === 0
  const shown = results.slice(0, SHOWN)

  useEffect(() => {
    list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const find = async (): Promise<void> => {
    if (!accountId) return
    setLookup({ busy: true, error: null })
    try {
      const person = await getClient().findPerson(accountId, query.trim())
      setFound((f) => [person, ...f.filter((p) => p.id !== person.id)])
      setQuery('')
      setLookup({ busy: false, error: null })
      onPick(person)
    } catch (e) {
      setLookup({
        busy: false,
        error: errorMessage(e, 'No one was found. Check the number or username.'),
      })
    }
  }

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((i) => Math.min(Math.max(i + step, 0), Math.max(shown.length - 1, 0)))
    } else if (event.key === 'Enter' && !isComposing(event.nativeEvent)) {
      const person = shown[active]
      if (person) {
        event.preventDefault()
        onPick(person)
      } else if (canLookup) {
        event.preventDefault()
        void find()
      }
    }
  }

  return (
    <>
      <label className="palette-input">
        <Search size={16} aria-hidden="true" />
        <input
          data-autofocus
          value={query}
          disabled={disabled}
          placeholder={placeholder}
          aria-label="Search people"
          role="combobox"
          aria-expanded={shown.length > 0}
          aria-controls={shown.length > 0 ? id : undefined}
          aria-activedescendant={shown[active] ? `${id}-${active}` : undefined}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(0)
            setLookup({ busy: false, error: null })
          }}
          onKeyDown={onKeyDown}
        />
      </label>
      <div className="dlg-scroll scroll" ref={list}>
        {people.status === 'loading' && <Loading text="Loading people…" />}
        {people.status === 'error' && (
          <div className="dlg-pad">
            <ErrorLine text={people.error ?? 'Could not load people.'} />
            <button type="button" className="btn" onClick={people.reload}>
              Try again
            </button>
          </div>
        )}
        {people.status === 'ready' && (
          <div className="palette-list">
            {/* Only the people are choices; looking somebody up is a button of its own. */}
            {shown.length > 0 && (
              <div
                id={id}
                role="listbox"
                aria-label="People"
                aria-multiselectable={mode === 'multi'}
              >
                {shown.map((p, i) => {
                  const on = selected?.has(p.id) ?? false
                  return (
                    <button
                      key={p.id}
                      id={`${id}-${i}`}
                      type="button"
                      role="option"
                      className="palette-row"
                      data-active={i === active}
                      data-picked={on || undefined}
                      aria-selected={mode === 'multi' ? on : i === active}
                      disabled={disabled}
                      onMouseMove={() => setActive(i)}
                      onClick={() => onPick(p)}
                    >
                      <Avatar name={p.name} seed={p.id} url={p.avatar_url} size={28} />
                      <span className="palette-label truncate">{p.name}</span>
                      {p.handle && <span className="palette-hint truncate">{p.handle}</span>}
                      {on && <Check size={16} aria-hidden="true" />}
                    </button>
                  )
                })}
              </div>
            )}
            {canLookup && (
              <button
                type="button"
                className="palette-row"
                disabled={lookup.busy || disabled}
                onClick={() => void find()}
              >
                <Search size={16} aria-hidden="true" />
                <span className="palette-label truncate">
                  {lookup.busy ? 'Looking…' : `Look up ${query.trim()}`}
                </span>
              </button>
            )}
            {lookup.error && <ErrorLine text={lookup.error} />}
            {results.length > SHOWN && (
              <p className="dlg-hint">
                Showing {SHOWN} of {results.length}. Type to narrow it down.
              </p>
            )}
            {results.length === 0 && !canLookup && (
              <Empty>{query.trim() ? 'No one matches.' : 'No one here yet.'}</Empty>
            )}
          </div>
        )}
      </div>
    </>
  )
}

function ChatRow({
  chat,
  picked,
  onToggle,
  onSend,
  sendable,
  disabled,
}: {
  chat: Chat
  picked: boolean
  onToggle: () => void
  onSend?: () => void
  /** Whether the button for onSend shows. The row stays the same element, so it keeps the focus. */
  sendable?: boolean
  disabled?: boolean
}) {
  const network = useNetwork(chat.network)
  const row = (
    <button
      type="button"
      className="palette-row"
      aria-pressed={picked}
      disabled={disabled}
      onClick={onToggle}
    >
      <Avatar
        name={chat.title}
        seed={chat.contact_id ?? chat.id}
        url={chat.avatar_url}
        size={28}
        networks={[chat.network]}
      />
      <span className="palette-label truncate">{chat.title}</span>
      <span className="palette-hint">
        {chat.community && `${chat.community} · `}
        {chat.kind === 'dm' ? network.name : `Group on ${network.name}`}
      </span>
      {picked && <Check size={16} aria-hidden="true" />}
    </button>
  )
  if (!onSend) return row
  return (
    <div className="palette-send">
      {row}
      {sendable && (
        <button
          type="button"
          className="btn"
          aria-label={`Forward to ${chat.title}`}
          disabled={disabled}
          onClick={onSend}
        >
          Forward
        </button>
      )}
    </div>
  )
}

interface ChatPickerProps {
  selected: Set<string>
  onToggle: (chat: Chat) => void
  /** Forwards to one chat at once, with a button on every row until a chat is ticked. */
  onSend?: (chat: Chat) => void
  limit: number
  placeholder?: string
  disabled?: boolean
  /** Leaves out chats that this cannot go to. */
  fits?: (chat: Chat) => boolean
}

/** Search and pick chats, newest first. */
export function ChatPicker({
  selected,
  onToggle,
  onSend,
  limit,
  placeholder = 'Search chats…',
  disabled,
  fits,
}: ChatPickerProps) {
  const chats = useStore((s) => s.chats)
  const [query, setQuery] = useState('')
  const sorted = useMemo(
    () =>
      Object.values(chats)
        .filter((c) => !c.blocked && !c.request)
        .sort((a, b) => b.last_activity_at - a.last_activity_at),
    [chats],
  )
  const results = useMemo(
    () =>
      sorted.filter(
        (c) =>
          (!query.trim() || matches(query, `${c.title} ${c.community ?? ''}`)) &&
          (!fits || fits(c)),
      ),
    [sorted, query, fits],
  )
  const full = selected.size >= limit
  return (
    <>
      <label className="palette-input">
        <Search size={16} aria-hidden="true" />
        <input
          data-autofocus
          value={query}
          placeholder={placeholder}
          aria-label="Search chats"
          autoComplete="off"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isComposing(e.nativeEvent)) {
              const first = results[0]
              if (first && !query.trim()) return
              if (first && !selected.has(first.id) && !full) {
                e.preventDefault()
                onToggle(first)
                setQuery('')
              }
            }
          }}
        />
      </label>
      <div className="dlg-scroll scroll">
        <div className="palette-list">
          {results.slice(0, 150).map((c) => (
            <ChatRow
              key={c.id}
              chat={c}
              picked={selected.has(c.id)}
              disabled={disabled || (full && !selected.has(c.id))}
              onToggle={() => onToggle(c)}
              onSend={onSend && (() => onSend(c))}
              sendable={selected.size === 0}
            />
          ))}
          {results.length > 150 && (
            <p className="dlg-hint">Showing 150 of {results.length}. Type to narrow it down.</p>
          )}
          {results.length === 0 && <Empty>No chat matches.</Empty>}
        </div>
      </div>
    </>
  )
}
