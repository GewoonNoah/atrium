import { CalendarSearch, ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { getClient } from '@/api/session'
import type { Message } from '@/api/types'
import { NetworkBadge } from '@/components/NetworkBadge'
import { useNow } from '@/hooks/useNow'
import { isComposing } from '@/lib/keys'
import { laterSearch, typingDelay } from '@/lib/laterSearch'
import type { Conversation } from '@/lib/merge'
import { isTouch } from '@/lib/screen'
import { formatRelative } from '@/lib/time'
import { wordsOf } from '@/lib/voiceText'
import { useStore } from '@/store'
import { PanelShell } from './SidePanel'
import { searchWords, Snippet } from './Snippet'

type Hit = Message & { chat_title?: string }

const MAX_CHATS = 20
const DELAY_MS = 60
// A live jump moves the timeline. Wait for a longer pause before doing that.
const JUMP_DELAY_MS = 200

interface Found {
  query: string
  hits: Hit[]
  status: 'ready' | 'error'
}

interface Find {
  query: string
  setQuery: (query: string) => void
  /** What was found, the newest message first. */
  hits: Hit[]
  /** The hit that the chat shows, or -1. */
  index: number
  words: string[]
  summary: string
  go: (index: number) => void
}

/** Searches one chat while somebody types. With `jump` the chat goes to the newest hit by itself. */
function useFind(conversation: Conversation, jump: boolean): Find {
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<Found | null>(null)
  const [index, setIndex] = useState(-1)
  const [delay] = useState(() => typingDelay(DELAY_MS))
  const q = query.trim()
  const idsKey = conversation.chatIds.join(',')

  useEffect(() => {
    if (q.length < 2) {
      setFound(null)
      setIndex(-1)
      return
    }
    const chatIds = idsKey.split(',').slice(0, MAX_CHATS)
    return laterSearch(
      jump ? JUMP_DELAY_MS : delay(),
      (signal) => getClient().search(q, { limit: 100, chatIds, signal }),
      (result) => {
        const newest = jump ? result.messages[0] : undefined
        setFound({ query: q, hits: result.messages, status: 'ready' })
        setIndex(newest ? 0 : -1)
        if (newest) void useStore.getState().openMessage(newest)
      },
      () => {
        setFound({ query: q, hits: [], status: 'error' })
        setIndex(-1)
      },
    )
  }, [q, idsKey, jump, delay])

  const hits = found?.hits ?? []
  const go = (at: number): void => {
    const hit = hits[at]
    if (!hit) return
    setIndex(at)
    void useStore.getState().openMessage(hit)
  }

  const summary = !found
    ? 'Type at least 2 letters'
    : found.status === 'error'
      ? 'Search did not work'
      : hits.length === 0
        ? 'No matches'
        : index >= 0
          ? `${index + 1} of ${hits.length}${hits.length >= 100 ? '+' : ''}`
          : `${hits.length}${hits.length >= 100 ? '+' : ''} ${hits.length === 1 ? 'match' : 'matches'}`

  return { query, setQuery, hits, index, words: searchWords(found?.query ?? q), summary, go }
}

const pickDate = (): void => useStore.getState().openDialog({ type: 'go-date' })

/**
 * Find on a phone: the field takes the place of the name of the chat, and the arrows and the
 * calendar that of the message field, so the messages stay on the screen.
 */
export function FindBar({ conversation }: { conversation: Conversation }) {
  const { query, setQuery, hits, index, summary, go } = useFind(conversation, true)
  const input = useRef<HTMLInputElement>(null)
  // During the tap that opens it: an iPhone only shows the keyboard then.
  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), [])
  // Opened from the details, which would otherwise cover the messages again afterwards.
  useEffect(() => {
    if (useStore.getState().panelOpen) useStore.setState({ panelOpen: false })
  }, [])

  const onKeyDown = (event: KeyboardEvent): void => {
    if (isComposing(event.nativeEvent)) return
    if (event.key === 'Enter') {
      event.preventDefault()
      // The chat is at the newest hit already; without the keyboard there is more of it to see.
      if (isTouch()) input.current?.blur()
      else go(index + (event.shiftKey ? -1 : 1))
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      go(index + (event.key === 'ArrowUp' ? 1 : -1))
    }
  }

  return (
    <>
      <div className="find-bar" role="search">
        <label className="side-field">
          <Search size={18} aria-hidden="true" />
          <input
            ref={input}
            data-find-input
            value={query}
            enterKeyHint="search"
            autoComplete="off"
            placeholder="Search this chat"
            aria-label="Search this chat"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
        </label>
        <button
          type="button"
          className="icon-btn"
          aria-label="Close search"
          onClick={() => useStore.getState().setSide(null)}
        >
          <X size={22} />
        </button>
      </div>
      <div className="find-foot">
        <button
          type="button"
          className="icon-btn"
          aria-label="Older match"
          disabled={index + 1 >= hits.length}
          onClick={() => go(index + 1)}
        >
          <ChevronUp size={22} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Newer match"
          disabled={index <= 0}
          onClick={() => go(index - 1)}
        >
          <ChevronDown size={22} />
        </button>
        <span className="truncate" role="status">
          {query.trim() && summary}
        </span>
        <button type="button" className="icon-btn" aria-label="Go to a date" onClick={pickDate}>
          <CalendarSearch size={22} />
        </button>
      </div>
    </>
  )
}

export function FindPanel({ conversation }: { conversation: Conversation }) {
  const { query, setQuery, hits, index, words, summary, go: show } = useFind(conversation, false)
  const input = useRef<HTMLInputElement>(null)
  const now = useNow()
  const merged = conversation.chats.length > 1

  useEffect(() => input.current?.select(), [])

  const go = (next: number): void => {
    if (hits.length === 0) return
    const at = (next + hits.length) % hits.length
    show(at)
    document
      .querySelector(`[data-hit="${CSS.escape(hits[at]?.id ?? '')}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (isComposing(event.nativeEvent)) return
    if (event.key === 'Enter') {
      event.preventDefault()
      go(index + (event.shiftKey ? -1 : 1))
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      go(index + (event.key === 'ArrowDown' ? 1 : -1))
    }
  }

  return (
    <PanelShell title="Find in chat" subtitle={conversation.title}>
      <div className="side-search">
        <label className="side-field">
          <Search size={15} aria-hidden="true" />
          <input
            ref={input}
            data-find-input
            data-autofocus
            value={query}
            placeholder="Search this chat"
            aria-label="Search this chat"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
        </label>
        <button
          className="icon-btn small"
          aria-label="Previous match"
          title="Previous match (Up)"
          disabled={hits.length === 0}
          onClick={() => go(index - 1)}
        >
          <ChevronUp size={16} />
        </button>
        <button
          className="icon-btn small"
          aria-label="Next match"
          title="Next match (Enter)"
          disabled={hits.length === 0}
          onClick={() => go(index + 1)}
        >
          <ChevronDown size={16} />
        </button>
        <button
          className="icon-btn small"
          aria-label="Go to a date"
          title="Go to a date"
          onClick={pickDate}
        >
          <CalendarSearch size={16} />
        </button>
      </div>
      <p className="side-summary" role="status">
        {summary}
      </p>
      <ul className="side-body scroll hits" aria-label="Matches">
        {hits.map((hit, i) => (
          <li key={hit.id}>
            <button
              className={`hit ${i === index ? 'current' : ''}`}
              data-hit={hit.id}
              aria-current={i === index || undefined}
              onClick={() => go(i)}
            >
              <span className="hit-line">
                {merged && <NetworkBadge id={hit.network} size={14} />}
                <b className="truncate">{hit.sender.is_me ? 'You' : hit.sender.name}</b>
                <span>{formatRelative(hit.timestamp, now)}</span>
              </span>
              <span className="hit-text">
                <Snippet text={wordsOf(hit) || 'Attachment'} words={words} />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </PanelShell>
  )
}
