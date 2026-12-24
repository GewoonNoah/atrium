import { ChevronDown, ChevronUp, Search } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { getClient } from '@/api/session'
import type { Message } from '@/api/types'
import { NetworkBadge } from '@/components/NetworkBadge'
import { usePhone } from '@/hooks/useNarrow'
import { useNow } from '@/hooks/useNow'
import { laterSearch } from '@/lib/laterSearch'
import type { Conversation } from '@/lib/merge'
import { isPhone } from '@/lib/screen'
import { formatRelative } from '@/lib/time'
import { wordsOf } from '@/lib/voiceText'
import { useStore } from '@/store'
import { PanelShell } from './SidePanel'
import { searchWords, Snippet } from './Snippet'

type Hit = Message & { chat_title?: string }

const MAX_CHATS = 20
const DELAY_MS = 200

interface Found {
  query: string
  hits: Hit[]
  status: 'ready' | 'error'
}

export function FindPanel({ conversation }: { conversation: Conversation }) {
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<Found | null>(null)
  const [index, setIndex] = useState(-1)
  const input = useRef<HTMLInputElement>(null)
  const now = useNow()
  // On a phone the list covers the chat, so it steps aside for the message you picked.
  const aside = usePhone() && index >= 0
  const merged = conversation.chats.length > 1
  const q = query.trim()
  const idsKey = conversation.chatIds.join(',')

  useEffect(() => input.current?.select(), [])

  useEffect(() => {
    if (q.length < 2) {
      setFound(null)
      setIndex(-1)
      return
    }
    const chatIds = idsKey.split(',').slice(0, MAX_CHATS)
    return laterSearch(
      DELAY_MS,
      (signal) => getClient().search(q, { limit: 100, chatIds, signal }),
      (result) => {
        setFound({ query: q, hits: result.messages, status: 'ready' })
        setIndex(-1)
      },
      () => setFound({ query: q, hits: [], status: 'error' }),
    )
  }, [q, idsKey])

  const hits = found?.hits ?? []
  const words = searchWords(found?.query ?? q)

  const go = (next: number): void => {
    if (hits.length === 0) return
    const at = (next + hits.length) % hits.length
    const hit = hits[at]
    if (!hit) return
    setIndex(at)
    void useStore.getState().openMessage(hit)
    if (isPhone()) input.current?.blur()
    document
      .querySelector(`[data-hit="${CSS.escape(hit.id)}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      go(index + (event.shiftKey ? -1 : 1))
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      go(index + (event.key === 'ArrowDown' ? 1 : -1))
    }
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

  return (
    <PanelShell
      title="Find in chat"
      subtitle={conversation.title}
      className={aside ? 'aside' : undefined}
    >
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
            onFocus={() => isPhone() && setIndex(-1)}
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
      </div>
      <p className="side-summary" role="status">
        {summary}
      </p>
      <ul className="side-body scroll hits" aria-label="Matches" hidden={aside}>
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
