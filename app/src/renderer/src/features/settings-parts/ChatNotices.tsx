import {
  AtSign,
  Bell,
  BellOff,
  Check,
  ChevronDown,
  ChevronRight,
  Inbox,
  Music2,
  Play,
  RotateCcw,
  Search,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import type { Chat, ChatPatch } from '@/api/types'
import { Avatar } from '@/components/Avatar'
import { Popover } from '@/components/Popover'
import { useNow } from '@/hooks/useNow'
import { useSounds } from '@/hooks/useSounds'
import { isMuted } from '@/lib/chats'
import { playSound } from '@/lib/sound'
import { formatUntil } from '@/lib/time'
import { useStore } from '@/store'
import { Fold } from './kit'

type Mode = 'all' | 'mentions' | 'muted' | 'low'

const modeOf = (c: Chat, now: number): Mode =>
  isMuted(c, now) ? 'muted' : c.low_priority ? 'low' : c.mentions_only ? 'mentions' : 'all'

const PATCHES: Record<Mode, ChatPatch> = {
  all: { muted_until: null, mentions_only: false, low_priority: false },
  mentions: { muted_until: null, mentions_only: true, low_priority: false },
  muted: { muted_until: -1, mentions_only: false, low_priority: false },
  low: { muted_until: null, mentions_only: false, low_priority: true },
}

const MODES: { id: Mode; label: string; icon: LucideIcon }[] = [
  { id: 'all', label: 'All messages', icon: Bell },
  { id: 'mentions', label: 'Mentions only', icon: AtSign },
  { id: 'muted', label: 'Muted', icon: BellOff },
  { id: 'low', label: 'Low priority', icon: Inbox },
]

/** A chat that notifies as usual is only in the list for its own sound. */
const GROUPS: { id: Mode; label: string; icon: LucideIcon }[] = [
  ...MODES.filter((m) => m.id !== 'all'),
  { id: 'all', label: 'Only a sound of their own', icon: Music2 },
]

/** So many chats of a group show at first; one more than this shows too, instead of a button. */
const FIRST = 5
/** From this many chats on there is a field to search them. */
const SEARCH_FROM = 9

function ChatRow({ chat, mode, now }: { chat: Chat; mode: Mode; now: number }) {
  const key = `chat:${chat.id}`
  const sound = useStore((s) => s.prefs.chats[key]?.sound)
  const sounds = useSounds(sound)
  const { setChatPref, patchChats } = useStore.getState()
  const soundLabel = sounds.find((s) => s.id === sound)?.label
  const until = mode === 'muted' && chat.muted_until && chat.muted_until > 0 ? chat.muted_until : 0
  const facts = [until ? `Muted until ${formatUntil(until, now)}` : '', soundLabel ?? ''].filter(
    Boolean,
  )
  const setMode = (next: Mode): void => {
    if (next !== mode) void patchChats([chat.id], PATCHES[next])
  }

  return (
    <Popover
      label={`Notifications for ${chat.title}`}
      className="chat-notice-menu"
      trigger={(p) => (
        <button type="button" className="chat-notice" {...p}>
          <Avatar
            name={chat.title}
            seed={chat.id}
            url={chat.avatar_url}
            size={32}
            networks={[chat.network]}
          />
          <span className="chat-notice-text">
            <b>{chat.title}</b>
            {facts.length > 0 && <span>{facts.join(' · ')}</span>}
          </span>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      )}
    >
      {(close) => (
        <>
          <div className="chat-notice-head">
            <Avatar
              name={chat.title}
              seed={chat.id}
              url={chat.avatar_url}
              size={32}
              networks={[chat.network]}
            />
            <b>{chat.title}</b>
          </div>
          {MODES.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className="menu-item"
              aria-pressed={id === mode}
              onClick={() => {
                close()
                setMode(id)
              }}
            >
              <Icon size={16} aria-hidden="true" />
              <span>{label}</span>
              {id === mode && <Check size={16} className="menu-check" aria-hidden="true" />}
            </button>
          ))}
          <div className="chat-notice-sound">
            <span aria-hidden="true">Sound</span>
            <div className="sounds" role="radiogroup" aria-label={`Sound for ${chat.title}`}>
              <button
                type="button"
                role="radio"
                aria-checked={!sound}
                onClick={() => setChatPref(key, { sound: undefined })}
              >
                Usual sound
              </button>
              {sounds.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  role="radio"
                  aria-checked={sound === s.id}
                  onClick={() => {
                    setChatPref(key, { sound: s.id })
                    playSound(s.id)
                  }}
                >
                  {s.id !== 'none' && <Play size={12} aria-hidden="true" />}
                  <span className="truncate">{s.label}</span>
                </button>
              ))}
            </div>
          </div>
          <button
            type="button"
            className="menu-item chat-notice-reset"
            onClick={() => {
              close()
              setMode('all')
              setChatPref(key, { sound: undefined })
            }}
          >
            <RotateCcw size={16} aria-hidden="true" />
            <span>Reset to default</span>
          </button>
        </>
      )}
    </Popover>
  )
}

/** The chats that do not follow the settings of the page, by what they do instead. */
export function ChatNotices() {
  const chats = useStore((s) => s.chats)
  const chatPrefs = useStore((s) => s.prefs.chats)
  const now = useNow()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<Partial<Record<Mode, boolean>>>({})
  const own = useMemo(
    () =>
      Object.values(chats)
        .map((chat) => ({ chat, mode: modeOf(chat, now) }))
        .filter(
          ({ chat, mode }) =>
            !chat.archived && (mode !== 'all' || chatPrefs[`chat:${chat.id}`]?.sound !== undefined),
        )
        .sort((a, b) => a.chat.title.localeCompare(b.chat.title)),
    [chats, chatPrefs, now],
  )
  const searchable = own.length >= SEARCH_FROM || query !== ''
  const wanted = query.trim().toLowerCase()
  const found = wanted ? own.filter((o) => o.chat.title.toLowerCase().includes(wanted)) : own

  return (
    <Fold
      id="chat-notices"
      title="Chats with their own settings"
      summary={GROUPS.map(({ id, label }) => ({
        label,
        count: own.filter((o) => o.mode === id).length,
      }))
        .filter((g) => g.count > 0)
        .map((g) => `${g.label} ${g.count}`)
        .join(' · ')}
      className="chat-notices"
    >
      <p className="fine">
        {own.length === 0
          ? 'Every chat follows the settings above. Mute a chat from its menu to see it here.'
          : 'These chats do not follow the settings above. Choose one to change it.'}
      </p>
      {searchable && (
        <div className="settings-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="text"
            autoComplete="off"
            spellCheck={false}
            value={query}
            placeholder="Search chats"
            aria-label="Search chats"
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button type="button" aria-label="Clear search" onClick={() => setQuery('')}>
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {wanted && found.length === 0 && (
        <p className="fine" role="status">
          No chat matches.
        </p>
      )}
      {GROUPS.map(({ id, label, icon: Icon }) => {
        const all = found.filter((o) => o.mode === id)
        if (all.length === 0) return null
        const folds = !wanted && all.length > FIRST + 1
        const shown = folds && !open[id] ? all.slice(0, FIRST) : all
        return (
          <div className="srows chat-notice-group" role="group" aria-label={label} key={id}>
            <div className="chat-notice-title">
              <Icon size={15} aria-hidden="true" />
              <h4>{label}</h4>
              <span>{all.length}</span>
            </div>
            {shown.map((o) => (
              <ChatRow key={o.chat.id} chat={o.chat} mode={id} now={now} />
            ))}
            {folds && (
              <button
                type="button"
                className="chat-notice-more"
                aria-expanded={!!open[id]}
                onClick={() => setOpen((was) => ({ ...was, [id]: !was[id] }))}
              >
                {open[id] ? 'Show less' : `Show all ${all.length}`}
                <ChevronDown size={15} aria-hidden="true" />
              </button>
            )}
          </div>
        )
      })}
    </Fold>
  )
}
