import { usePhone } from '@/hooks/useNarrow'
import { viaName } from '@/lib/accounts'
import { Clock, CornerDownLeft, Search, SlidersHorizontal, UserPlus, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { getClient } from '@/api/session'
import type { Person, SearchResult } from '@/api/types'
import { Avatar } from '@/components/Avatar'
import { Dialog } from '@/components/Dialog'
import { NetworkBadge } from '@/components/NetworkBadge'
import { useActiveConversation, useAllConversations } from '@/hooks/useConversations'
import { isComposing } from '@/lib/keys'
import { laterSearch } from '@/lib/laterSearch'
import type { Conversation } from '@/lib/merge'
import { joinNames, networkInfo } from '@/lib/networks'
import { isStatusChat } from '@/lib/status'
import { addDays, formatRelative, formatWake } from '@/lib/time'
import { parseWhen } from '@/lib/when'
import { wordsOf } from '@/lib/voiceText'
import { useStore } from '@/store'
import { inboxMail } from '@/store/selectors'
import { openPersonChat, useAiReady } from './chatActions'
import {
  appCommands,
  conversationCommands,
  mailCommands,
  matches,
  type Command,
  writeNext,
} from './commands'
import { COMMAND_BAR_SETTINGS } from './settings-parts/entries'
import { SECTION_ICONS, SECTION_TITLES, type SettingEntry } from './settings-parts/kit'
import { searchSettings } from './settings-parts/search'
import { searchWords, Snippet } from './Snippet'

const SEARCH_DELAY_MS = 32
const MAX_JUMPS = 8
const MAX_PEOPLE = 5
const MAX_MESSAGES = 20
const MAX_HINTS = 6
const MAX_SETTINGS = 6

interface Row {
  id: string
  content: ReactNode
  run: () => void
  /** The bar stays open, for rows that only help to write the search. */
  keepOpen?: boolean
}

interface Group {
  label: string
  rows: Row[]
}

type FilterKey = 'from' | 'in' | 'has' | 'before' | 'after'
interface Chip {
  key: FilterKey
  value: string
}

const FILTERS: { key: FilterKey; hint: string }[] = [
  { key: 'from', hint: 'messages from a person' },
  { key: 'in', hint: 'in a chat or network' },
  { key: 'has', hint: 'photo, video, audio, file or link' },
  { key: 'before', hint: 'sent before a date' },
  { key: 'after', hint: 'sent after a date' },
]

const HAS = ['photo', 'video', 'audio', 'file', 'link']
const HAS_ALIASES: Record<string, string> = {
  photo: 'photo',
  photos: 'photo',
  image: 'photo',
  images: 'photo',
  video: 'video',
  videos: 'video',
  audio: 'audio',
  voice: 'audio',
  file: 'file',
  files: 'file',
  link: 'link',
  links: 'link',
  url: 'link',
}

const EMPTY: SearchResult = { chats: [], contacts: [], messages: [] }

const pad = (n: number): string => String(n).padStart(2, '0')
const isoDay = (ts: number): string => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const fold = (v: string): string =>
  v
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()

/** Turns "yesterday" or "2026-03-01" into a date the core understands, or null. */
function dateValue(input: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(input)) return input
  const now = Date.now()
  const words: Record<string, number> = {
    today: 0,
    yesterday: 1,
    week: 7,
    month: 30,
    year: 365,
  }
  const at = words[input.toLowerCase()]
  if (at !== undefined) return isoDay(addDays(now, -at))
  const parsed = parseWhen(input, addDays(now, -400))
  return parsed && parsed < now ? isoDay(parsed) : null
}

function validChip(key: FilterKey, raw: string): Chip | null {
  const value = raw.replace(/^"|"$/g, '').trim()
  if (!value) return null
  if (key === 'has') {
    const kind = HAS_ALIASES[value.toLowerCase()]
    return kind ? { key, value: kind } : null
  }
  if (key === 'before' || key === 'after') {
    const date = dateValue(value)
    return date ? { key, value: date } : null
  }
  return { key, value }
}

/** Moves finished `from:sanne ` words out of the text and into chips. */
function absorb(text: string, chips: Chip[]): { text: string; chips: Chip[] } {
  let out = text
  const next = [...chips]
  for (;;) {
    const m = /(^|\s)(from|in|has|before|after):("[^"]+"|[^\s"]+)\s/i.exec(out)
    if (!m) break
    const chip = validChip(m[2]?.toLowerCase() as FilterKey, m[3] ?? '')
    if (!chip) break
    next.push(chip)
    out = out.slice(0, m.index) + m[1] + out.slice(m.index + m[0].length)
  }
  return { text: next.length === chips.length ? text : out.trimStart(), chips: next }
}

const quoted = (value: string): string => (/\s/.test(value) ? `"${value}"` : value)

function buildQuery(chips: Chip[], text: string): string {
  return [...chips.map((c) => `${c.key}:${quoted(c.value)}`), text.trim()].filter(Boolean).join(' ')
}

/** Debounced full-text search in the core. */
function useSearch(query: string, enabled: boolean): SearchResult {
  const [found, setFound] = useState<{ query: string; result: SearchResult }>({
    query: '',
    result: EMPTY,
  })
  useEffect(() => {
    if (!enabled) return
    return laterSearch(
      SEARCH_DELAY_MS,
      (signal) => getClient().search(query, { limit: MAX_MESSAGES, signal }),
      (result) => setFound({ query, result }),
    )
  }, [query, enabled])
  return enabled ? found.result : EMPTY
}

const peopleCache = new Map<string, Person[]>()

/** People each connected network knows, for starting a chat with someone new. */
function useNetworkPeople(enabled: boolean): { accountId: string; person: Person }[] {
  const accounts = useStore((s) => s.accounts)
  const [version, bump] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let live = true
    for (const account of Object.values(accounts)) {
      if (account.state !== 'connected' || peopleCache.has(account.id)) continue
      peopleCache.set(account.id, [])
      getClient()
        .accountPeople(account.id)
        .then(
          (list) => {
            peopleCache.set(account.id, list)
            if (live) bump((n) => n + 1)
          },
          () => peopleCache.delete(account.id),
        )
    }
    return () => {
      live = false
    }
  }, [enabled, accounts])
  return useMemo(
    () =>
      Object.values(accounts).flatMap((a) =>
        (peopleCache.get(a.id) ?? [])
          .filter((p) => !p.chat_id && !p.is_me)
          .map((person) => ({
            accountId: a.id,
            person,
          })),
      ),
    // The cache lives outside React; every load bumps the version.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [accounts, version],
  )
}

function commandRow(command: Command): Row {
  return {
    id: `cmd:${command.id}`,
    run: command.run,
    content: (
      <>
        <span className="palette-label">{command.label}</span>
        {command.shortcut && <span className="palette-key">{command.shortcut}</span>}
      </>
    ),
  }
}

function settingRow(entry: SettingEntry): Row {
  const Icon = SECTION_ICONS[entry.section]
  return {
    id: `setting:${entry.id}`,
    run: () => useStore.getState().openSettings(entry.section, entry.id),
    content: (
      <>
        <Icon size={15} aria-hidden="true" />
        <span className="palette-label truncate">{entry.title}</span>
        <span className="palette-hint">{SECTION_TITLES[entry.section]}</span>
      </>
    ),
  }
}

function chipLabel(chip: Chip): string {
  return `${chip.key}: ${chip.value}`
}

export function CommandPalette() {
  const phone = usePhone()
  const [text, setText] = useState('')
  const [chips, setChips] = useState<Chip[]>([])
  const [selected, setSelected] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const active = useActiveConversation()
  const all = useAllConversations()
  const ai = useAiReady()
  const networks = useStore((s) => s.networks)
  const accounts = useStore((s) => s.accounts)
  const contacts = useStore((s) => s.contacts)
  const back = useStore((s) => s.back)
  // Commands read many parts of the store; a snapshot per keystroke is plenty.
  const prefs = useStore((s) => s.prefs)
  const panelOpen = useStore((s) => s.panelOpen)
  const side = useStore((s) => s.side)
  const labels = useStore((s) => s.labels)
  const [now] = useState(() => Date.now())

  const t = text.trim()
  const filtered = chips.length > 0
  const query = buildQuery(chips, text)
  const searching = t.length >= 2 || filtered
  const search = useSearch(query, searching)
  const people = useNetworkPeople(t.length >= 2 && !filtered)
  const close = (): void => useStore.getState().setPaletteOpen(false)

  // Words are folded once, so thousands of chats stay quick to scan.
  const index = useMemo(
    () =>
      all.map((c) => ({ c, words: fold(`${c.title} ${c.community ?? ''}`).split(/[\s.@/_-]+/) })),
    [all],
  )

  const known = useMemo(() => new Set(all.flatMap((c) => c.chatIds)), [all])

  const word = /\S*$/.exec(text)?.[0] ?? ''
  const addChip = (chip: Chip): void => {
    setChips((prev) => [...prev, chip])
    setText((prev) => prev.slice(0, prev.length - word.length).trimEnd())
    setSelected(0)
    field.current?.focus()
  }

  const hints = useMemo<Row[]>(() => {
    if (!word) return []
    const colon = word.indexOf(':')
    const rows: Row[] = []
    if (colon < 0) {
      if (!/^[a-z]{2,}$/i.test(word)) return []
      for (const f of FILTERS.filter(
        (x) => x.key.startsWith(word.toLowerCase()) && x.key !== word,
      )) {
        rows.push({
          id: `hint:${f.key}`,
          keepOpen: true,
          run: () => {
            setText((prev) => `${prev.slice(0, prev.length - word.length)}${f.key}:`)
            setSelected(0)
            field.current?.focus()
          },
          content: (
            <>
              <SlidersHorizontal size={15} aria-hidden="true" />
              <span className="palette-label">
                <b>{f.key}:</b> {f.hint}
              </span>
              <span className="palette-hint">Tab</span>
            </>
          ),
        })
      }
      return rows
    }
    const key = word.slice(0, colon).toLowerCase() as FilterKey
    const partial = word.slice(colon + 1).replace(/^"/, '')
    if (!FILTERS.some((f) => f.key === key)) return []
    const add = (chip: Chip, label: ReactNode, hint?: string): void => {
      rows.push({
        id: `hint:${key}:${chip.value}`,
        keepOpen: true,
        run: () => addChip(chip),
        content: (
          <>
            <SlidersHorizontal size={15} aria-hidden="true" />
            <span className="palette-label">
              <b>{key}:</b> {label}
            </span>
            {hint && <span className="palette-hint">{hint}</span>}
          </>
        ),
      })
    }
    const p = fold(partial)
    const starts = (v: string): boolean => {
      if (!p) return true
      const folded = fold(v)
      // Most names do not have it anywhere, and finding that out is cheaper than taking them apart.
      return folded.includes(p) && folded.split(/[\s.@/_-]+/).some((w) => w.startsWith(p))
    }
    if (key === 'from') {
      if (starts('me')) add({ key, value: 'me' }, 'Me')
      const seen = new Set<string>()
      for (const { c } of index) {
        if (rows.length >= MAX_HINTS) break
        if (c.kind !== 'dm' || !c.title || seen.has(c.title) || !starts(c.title)) continue
        seen.add(c.title)
        add({ key, value: c.title }, c.title)
      }
      for (const contact of Object.values(contacts)) {
        if (rows.length >= MAX_HINTS) break
        if (
          !contact.display_name ||
          seen.has(contact.display_name) ||
          !starts(contact.display_name)
        )
          continue
        seen.add(contact.display_name)
        add({ key, value: contact.display_name }, contact.display_name)
      }
    } else if (key === 'in') {
      for (const id of new Set(Object.values(accounts).map((a) => a.network))) {
        const name = networkInfo(networks, id).name
        if (starts(name)) add({ key, value: id }, name, 'Network')
      }
      for (const { c } of index) {
        if (rows.length >= MAX_HINTS) break
        if (c.title && starts(c.title)) add({ key, value: c.title }, c.title, 'Chat')
      }
    } else if (key === 'has') {
      for (const h of HAS) if (!p || h.startsWith(p)) add({ key, value: h }, h)
    } else {
      const choices: [string, number][] = [
        ['Today', 0],
        ['Yesterday', 1],
        ['A week ago', 7],
        ['A month ago', 30],
        ['A year ago', 365],
      ]
      const typed = dateValue(partial)
      if (typed) add({ key, value: typed }, typed)
      for (const [label, days] of choices) {
        if (rows.length >= MAX_HINTS) break
        if (starts(label))
          add({ key, value: isoDay(addDays(now, -days)) }, label, isoDay(addDays(now, -days)))
      }
      if (rows.length === 0 || !typed) {
        rows.push({
          id: `hint:${key}:format`,
          keepOpen: true,
          run: () => field.current?.focus(),
          content: (
            <span className="palette-label palette-dim">Or type a date such as 2026-03-01</span>
          ),
        })
      }
    }
    return rows.slice(0, MAX_HINTS + 2)
    // addChip only reads state through setters and the current word.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [word, index, contacts, accounts, networks, now])

  const groups = useMemo<Group[]>(() => {
    const s = useStore.getState()
    const filter = (commands: Command[]): Row[] =>
      commands.filter((c) => matches(t, `${c.label} ${c.keywords ?? ''}`)).map(commandRow)

    const jumpRow = (c: Conversation): Row => ({
      id: `jump:${c.key}`,
      run: () => {
        s.openConversation(c.key)
        writeNext()
      },
      content: (
        <>
          <Avatar name={c.title || '?'} seed={c.contactId ?? c.key} url={c.avatarUrl} size={22} />
          <span className="palette-label truncate">{c.title || 'Unnamed chat'}</span>
          <span className="palette-hint">
            {c.archived ? 'Archived · ' : ''}
            {c.community && `${c.community} · `}
            {joinNames([
              ...new Set(
                c.chats.map((chat) =>
                  viaName(s.accounts, chat.account_id, networkInfo(networks, chat.network).name),
                ),
              ),
            ])}
          </span>
        </>
      ),
    })

    let jumps: Row[] = []
    if (t && !filtered) {
      const needles = fold(t).split(/\s+/).filter(Boolean)
      for (const { c, words } of index) {
        if (jumps.length >= MAX_JUMPS) break
        if (needles.every((n) => words.some((w) => w.startsWith(n)))) jumps.push(jumpRow(c))
      }
      for (const chat of search.chats
        .filter((c) => !known.has(c.id) && !isStatusChat(c))
        .slice(0, MAX_JUMPS)) {
        jumps.push({
          id: `chat:${chat.id}`,
          run: () => {
            s.adoptChats([chat])
            s.openChat(chat.id)
            writeNext()
          },
          content: (
            <>
              <Avatar name={chat.title || '?'} seed={chat.id} url={chat.avatar_url} size={22} />
              <span className="palette-label truncate">{chat.title || 'Unnamed chat'}</span>
              <span className="palette-hint">Archived</span>
            </>
          ),
        })
      }
    } else if (!t && !filtered) {
      const byKey = new Map(all.map((c) => [c.key, c]))
      const recent: Conversation[] = []
      for (const key of [...back].reverse()) {
        const c = byKey.get(key)
        if (c && c.key !== active?.key && !recent.includes(c)) recent.push(c)
      }
      for (const c of all) {
        if (recent.length >= 6) break
        if (!c.archived && c.key !== active?.key && !recent.includes(c)) recent.push(c)
      }
      jumps = recent.slice(0, 6).map(jumpRow)
    }

    const startChat: Row[] = people
      .filter(({ person }) => matches(t, person.name || person.handle || ''))
      .slice(0, MAX_PEOPLE)
      .map(({ accountId, person }) => {
        const network = accounts[accountId]?.network ?? ''
        return {
          id: `person:${accountId}:${person.id}`,
          run: () =>
            void openPersonChat(accountId, person.id).then((opened) => opened && writeNext()),
          content: (
            <>
              <Avatar
                name={person.name || '?'}
                seed={person.id}
                url={person.avatar_url}
                size={22}
              />
              <span className="palette-label truncate">{person.name || person.handle}</span>
              <span className="palette-hint">
                <UserPlus size={12} aria-hidden="true" /> New chat on{' '}
                {networkInfo(networks, network).name}
              </span>
            </>
          ),
        }
      })

    const words = searchWords(query)
    const messages = search.messages.map<Row>((m) => ({
      id: `msg:${m.id}`,
      run: () => {
        void (async () => {
          if (!useStore.getState().chats[m.chat_id]) {
            const page = await getClient().chats({ filter: 'archived', limit: 200 })
            s.adoptChats(page.chats)
          }
          const opened = s.openMessage(m)
          writeNext()
          await opened
        })().catch(() => s.showToast('Could not open that message', { tone: 'error' }))
      },
      content: (
        <>
          <NetworkBadge id={m.network} size={20} />
          <span className="palette-message">
            <span className="truncate">
              <b>{m.sender.is_me ? 'You' : m.sender.name}</b>
              {m.chat_title && m.chat_title !== m.sender.name && ` in ${m.chat_title}`}
            </span>
            <span className="truncate">
              <Snippet text={wordsOf(m) || 'Attachment'} words={words} />
            </span>
          </span>
          <span className="palette-hint">{formatRelative(m.timestamp, now)}</span>
        </>
      ),
    }))

    // "snooze tomorrow 9" and friends: a time typed in plain words.
    const later: Row[] = []
    const natural = /^(?:snooze|remind(?: me)?|later|zz)\s+(.+)$/i.exec(t)
    if (active && natural) {
      const at = parseWhen(natural[1] ?? '', now)
      if (at) {
        later.push({
          id: 'snooze-when',
          run: () => s.snooze(at, active.key),
          content: (
            <>
              <Clock size={15} aria-hidden="true" />
              <span className="palette-label truncate">
                Remind me about {active.title} {formatWake(at, now)}
              </span>
            </>
          ),
        })
      }
    }

    // In the mail screen the commands are about the mail there, not about the chat behind it.
    const mail = s.view === 'mail' || !!inboxMail(s)
    const here = mail ? mailCommands(s) : active ? conversationCommands(s, active, now, ai) : []
    const hereLabel = mail ? 'This mail' : active?.title || 'This chat'
    const conversation = filtered ? [] : filter(here)
    const app = filtered ? [] : filter(appCommands(s, now))
    const settings =
      t.length < 2 || filtered
        ? []
        : searchSettings(COMMAND_BAR_SETTINGS, t, SECTION_TITLES)
            .slice(0, MAX_SETTINGS)
            .map(settingRow)
    const result: Group[] =
      t || filtered
        ? [
            { label: 'Search', rows: hints },
            { label: 'Remind me', rows: later },
            { label: 'Chats and people', rows: jumps },
            { label: hereLabel, rows: conversation },
            { label: 'Atrium', rows: app },
            { label: 'Settings', rows: settings },
            { label: 'Start a chat', rows: startChat },
            { label: 'Messages', rows: messages },
          ]
        : [
            { label: 'Search', rows: hints },
            ...(mail ? [{ label: hereLabel, rows: conversation }] : []),
            { label: 'Recent', rows: jumps },
            ...(mail ? [] : [{ label: hereLabel, rows: conversation.slice(0, 7) }]),
            { label: 'Atrium', rows: filter(appCommands(s, now)).slice(0, 8) },
          ]
    return result.filter((g) => g.rows.length > 0)
    // prefs, panelOpen, side and labels change what the commands say.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    t,
    filtered,
    query,
    all,
    index,
    known,
    active,
    search,
    hints,
    people,
    networks,
    accounts,
    back,
    ai,
    prefs,
    panelOpen,
    side,
    labels,
    now,
  ])

  const rows = groups.flatMap((g) => g.rows)
  const at = Math.min(selected, Math.max(0, rows.length - 1))

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [at, query])

  const run = (row: Row | undefined): void => {
    if (!row) return
    if (!row.keepOpen) close()
    row.run()
  }

  const onChange = (value: string): void => {
    const next = absorb(value, chips)
    setText(next.text)
    setChips(next.chips)
    setSelected(0)
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (isComposing(event.nativeEvent)) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      if (rows.length > 0) setSelected((at + step + rows.length) % rows.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      run(rows[at])
    } else if (event.key === 'Tab' && !event.shiftKey && hints[0]) {
      event.preventDefault()
      run(hints.find((h) => h.id === rows[at]?.id) ?? hints[0])
    } else if (event.key === 'Backspace' && text === '' && chips.length > 0) {
      event.preventDefault()
      setChips((prev) => prev.slice(0, -1))
    }
  }

  let position = -1
  return (
    <Dialog label="Command bar" width={640} onClose={close}>
      <div className="palette-input">
        <Search size={16} aria-hidden="true" />
        <div className="palette-field">
          {chips.map((chip, i) => (
            <span key={`${chip.key}:${chip.value}`} className="palette-chip">
              {chipLabel(chip)}
              <button
                aria-label={`Remove filter ${chipLabel(chip)}`}
                onClick={() => {
                  setChips((prev) => prev.filter((_, j) => j !== i))
                  field.current?.focus()
                }}
              >
                <X size={12} />
              </button>
            </span>
          ))}
          <input
            ref={field}
            data-autofocus
            value={text}
            placeholder={
              chips.length ? 'Add words or another filter' : 'Type a name, a command or a message…'
            }
            role="combobox"
            aria-label="Search or run a command"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={rows[at] ? `palette-${at}` : undefined}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKeyDown}
          />
        </div>
        {phone ? (
          <button className="icon-btn small" aria-label="Close" onClick={close}>
            <X size={16} />
          </button>
        ) : (
          <span className="kbd">esc</span>
        )}
      </div>
      <div className="palette-list scroll" id="palette-list" role="listbox" ref={list}>
        {groups.map((group) => (
          <div key={group.label} role="group" aria-label={group.label}>
            <div className="section-label truncate">{group.label}</div>
            {group.rows.map((row) => {
              position += 1
              const here = position
              return (
                <div
                  key={row.id}
                  id={`palette-${here}`}
                  role="option"
                  aria-selected={here === at}
                  className="palette-row"
                  onPointerMove={() => here !== at && setSelected(here)}
                  onPointerDown={(e) => row.keepOpen && e.preventDefault()}
                  onClick={() => run(row)}
                >
                  {row.content}
                  {here === at && (
                    <CornerDownLeft size={13} className="palette-enter" aria-hidden="true" />
                  )}
                </div>
              )
            })}
          </div>
        ))}
        {rows.length === 0 && (
          <p className="palette-none" role="presentation">
            {searching ? `Nothing found for “${t || query}”.` : 'Start typing to search.'}
          </p>
        )}
      </div>
      {/* The focus stays in the field, so a screen reader would not hear that the list is empty. */}
      <div className="sr-only" role="status">
        {rows.length === 0 && searching && `Nothing found for “${t || query}”.`}
      </div>
      <div className="palette-foot" aria-hidden="true">
        <span>
          <span className="kbd">↑↓</span> move
        </span>
        <span>
          <span className="kbd">↵</span> open
        </span>
        <span>
          <span className="kbd">from:</span> <span className="kbd">in:</span>{' '}
          <span className="kbd">has:</span> <span className="kbd">before:</span>{' '}
          <span className="kbd">after:</span> narrow a search
        </span>
      </div>
    </Dialog>
  )
}
