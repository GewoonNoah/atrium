import { MessageSquare, Phone, Search, Video } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { getClient } from '@/api/session'
import type { Message } from '@/api/types'
import { useCalls } from '@/calls'
import { canCallBack, isMissed, recordDetail, recordTitle } from '@/calls/text'
import { Avatar } from '@/components/Avatar'
import { displayName } from '@/lib/files'
import { formatClock, formatDayLabel } from '@/lib/time'
import { useStore } from '@/store'
import { CallIcon } from './thread-parts/CallCard'
import { useEnd, usePages } from './usePages'

const PAGE = 60
const SEARCH_MS = 200

/** Calls of one day under its name, newest first. */
function byDay(calls: Message[], now: number): { label: string; calls: Message[] }[] {
  const out: { label: string; calls: Message[] }[] = []
  for (const call of calls) {
    const label = formatDayLabel(call.timestamp, now)
    const last = out.at(-1)
    if (last?.label === label) last.calls.push(call)
    else out.push({ label, calls: [call] })
  }
  return out
}

/** Every call that was made or came in, over all networks. */
export function CallsPage() {
  const [missed, setMissed] = useState(false)
  const [text, setText] = useState('')
  const [asked, setAsked] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setAsked(text.trim()), text.trim() ? SEARCH_MS : 0)
    return () => clearTimeout(timer)
  }, [text])
  const { found, error, next, retry } = usePages(
    JSON.stringify([missed, asked]),
    (cursor) => getClient().callHistory({ missed, q: asked, limit: PAGE, cursor }),
    (message) => !!message.call,
  )
  const end = useEnd(next, !!error)
  // The times follow the 12 or 24-hour setting.
  useStore((s) => s.prefs.clock)
  const calls = found?.messages
  const days = useMemo(() => byDay(calls ?? [], Date.now()), [calls])

  return (
    <main className="page all-files scroll">
      <div className="all-files-in calls-page">
        <header>
          <h1>Calls</h1>
          <p>Every call in your chats, over all networks.</p>
        </header>
        <div className="all-files-bar">
          <div className="inbox-search mail-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="text"
              value={text}
              placeholder="Search by name"
              aria-label="Search calls"
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return
                e.stopPropagation()
                if (text) setText('')
                else e.currentTarget.blur()
              }}
            />
          </div>
        </div>
        <div className="side-tabs" role="tablist" aria-label="Which calls">
          <button role="tab" aria-selected={!missed} onClick={() => setMissed(false)}>
            All
          </button>
          <button role="tab" aria-selected={missed} onClick={() => setMissed(true)}>
            Missed
          </button>
        </div>
        {calls?.length === 0 && (
          <div className="empty">
            <h2>{missed ? 'No missed calls' : 'No calls yet'}</h2>
            <p>
              {asked ? 'Try another name.' : 'Calls that you make or get in Atrium show up here.'}
            </p>
          </div>
        )}
        {days.map((day) => (
          <section key={day.label}>
            <h2 className="section-label">{day.label}</h2>
            {day.calls.map((call) => (
              <Row key={call.id} call={call} />
            ))}
          </section>
        ))}
        {error ? (
          <div className="all-files-end" role="alert">
            <span>{error}</span>
            <button type="button" className="btn" onClick={retry}>
              Try again
            </button>
          </div>
        ) : (
          (!found || found.cursor) && (
            <div className="all-files-end" ref={end}>
              <span className="spinner" role="status" aria-label="Loading" />
            </div>
          )
        )}
      </div>
    </main>
  )
}

function Row({ call }: { call: Message }) {
  const chat = useStore((s) => s.chats[call.chat_id])
  const busy = useCalls((s) => !!s.mine || !!s.starting)
  const { start } = useCalls.getState()
  const name = displayName(chat?.title || call.chat_title || call.sender.name)
  const detail = recordDetail(call)
  return (
    <div className="calls-row" data-missed={isMissed(call) || undefined}>
      <button
        type="button"
        className="calls-open"
        aria-label={`${name}, ${recordTitle(call)}, ${formatClock(call.timestamp)}. Show in chat`}
        onClick={() => void useStore.getState().openMessage(call)}
      >
        <Avatar
          name={name}
          seed={chat?.contact_id ?? call.chat_id}
          url={chat?.avatar_url}
          size={40}
          networks={[call.network]}
        />
        <span className="calls-text">
          <strong className="truncate">
            <bdi>{name}</bdi>
          </strong>
          <span className="calls-what">
            <CallIcon message={call} size={14} />
            <span className="truncate">
              {recordTitle(call)}
              {detail && <span className="call-length"> · {detail}</span>}
            </span>
          </span>
        </span>
        <time className="calls-time">{formatClock(call.timestamp)}</time>
        <MessageSquare size={16} className="calls-show" aria-hidden="true" />
      </button>
      {!call.call?.group && canCallBack(chat) && (
        <>
          <button
            type="button"
            className="icon-btn"
            aria-label={`Call ${name}`}
            title="Call"
            disabled={busy}
            onClick={() => void start(chat.id, false)}
          >
            <Phone size={18} />
          </button>
          {chat.capabilities.video_call && (
            <button
              type="button"
              className="icon-btn"
              aria-label={`Video call with ${name}`}
              title="Video call"
              disabled={busy}
              onClick={() => void start(chat.id, true)}
            >
              <Video size={18} />
            </button>
          )}
        </>
      )}
    </div>
  )
}
