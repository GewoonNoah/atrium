import { Link2, MessageSquare, Search } from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { Message, NetworkID, SharedKind } from '@/api/types'
import { displayName } from '@/lib/files'
import { fullLinks } from '@/lib/links'
import { networkInfo } from '@/lib/networks'
import { useStore } from '@/store'
import type { MediaItem } from '@/store/types'
import { FileLine } from './FilesPanel'
import { MediaTile } from './MediaTile'
import { isVisual } from './viewer/kind'
import { useShared } from './viewer/shared'

const KINDS: { id: SharedKind; label: string }[] = [
  { id: 'media', label: 'Photos and videos' },
  { id: 'files', label: 'Files' },
  { id: 'links', label: 'Links' },
]
const SEARCH_MS = 200
const NONE: Message[] = []

const month = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' })
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

/** Items of one month under its name, newest first. */
function byMonth<T>(items: T[], at: (item: T) => number): { label: string; items: T[] }[] {
  const out: { label: string; items: T[] }[] = []
  for (const item of items) {
    const label = month.format(at(item))
    const last = out.at(-1)
    if (last?.label === label) last.items.push(item)
    else out.push({ label, items: [item] })
  }
  return out
}

/** Every photo, file and link of all chats together. */
export function AllFiles() {
  const [kind, setKind] = useState<SharedKind>('media')
  const [text, setText] = useState('')
  const [asked, setAsked] = useState('')
  const [network, setNetwork] = useState<NetworkID | ''>('')
  const accounts = useStore((s) => s.accounts)
  const networks = useStore((s) => s.networks)
  const used = useMemo(
    () => [...new Set(Object.values(accounts).map((a) => a.network))],
    [accounts],
  )
  useEffect(() => {
    const timer = setTimeout(() => setAsked(text.trim()), text.trim() ? SEARCH_MS : 0)
    return () => clearTimeout(timer)
  }, [text])
  const { found, error, next, retry } = useShared(kind, asked, network)

  // The next page comes in before the end of this one is in view.
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = end.current
    if (!el || error) return
    const watcher = new IntersectionObserver(([entry]) => entry?.isIntersecting && next(), {
      rootMargin: '800px',
    })
    watcher.observe(el)
    return () => watcher.disconnect()
  }, [next, error])

  const messages = found?.messages ?? NONE
  return (
    <main className="page all-files scroll">
      <div className="all-files-in">
        <header>
          <h1>Files</h1>
          <p>Everything that was shared in your chats, over all networks.</p>
        </header>
        <div className="all-files-bar">
          <div className="inbox-search mail-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="text"
              value={text}
              placeholder="Search by person, chat or name"
              aria-label="Search files"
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
          {used.length > 1 && (
            <select
              className="input select"
              aria-label="Network"
              value={network}
              onChange={(e) => setNetwork(e.target.value as NetworkID | '')}
            >
              <option value="">Every network</option>
              {used.map((n) => (
                <option key={n} value={n}>
                  {networkInfo(networks, n).name}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="side-tabs" role="tablist" aria-label="Kind of content">
          {KINDS.map((k) => (
            <button
              key={k.id}
              role="tab"
              aria-selected={kind === k.id}
              onClick={() => setKind(k.id)}
            >
              {k.label}
            </button>
          ))}
        </div>
        {found && messages.length === 0 && (
          <div className="empty">
            <h2>Nothing found</h2>
            <p>
              {asked || network
                ? 'Try another word, or every network.'
                : 'What people share in your chats shows up here.'}
            </p>
          </div>
        )}
        {kind === 'media' ? (
          <Photos messages={messages} />
        ) : kind === 'files' ? (
          <FileList messages={messages} />
        ) : (
          <Links messages={messages} />
        )}
        {error ? (
          <div className="all-files-end" role="alert">
            <span>{error}</span>
            <button type="button" className="btn" onClick={retry}>
              Try again
            </button>
          </div>
        ) : !found || found.cursor ? (
          <div className="all-files-end" ref={end}>
            <span className="spinner" role="status" aria-label="Loading" />
          </div>
        ) : (
          // Asking every chat for more from here would be too much at once; the import does it calmly.
          used.length > 0 && (
            <div className="all-files-end">
              <span>Your networks may have older files than these.</span>
              <button
                type="button"
                className="btn"
                onClick={() => useStore.getState().setView('stats')}
              >
                Get older messages
              </button>
            </div>
          )
        )}
      </div>
    </main>
  )
}

const chatOf = (m: Message): string => displayName(m.chat_title || m.sender.name)

// These three keep every page that came in, so typing in the search field must not draw them again.
const Photos = memo(function Photos({ messages }: { messages: Message[] }) {
  // The photos of one message stay in the order in which they were sent.
  const items = useMemo<MediaItem[]>(
    () =>
      messages.flatMap((message) =>
        message.attachments.filter(isVisual).map((attachment) => ({ attachment, message })),
      ),
    [messages],
  )
  const places = useMemo(() => new Map(items.map((item, i) => [item, i])), [items])
  const months = useMemo(() => byMonth(items, (i) => i.message.timestamp), [items])
  return months.map((m) => (
    <section key={m.label}>
      <h2 className="section-label">{m.label}</h2>
      <div className="all-files-grid">
        {m.items.map((item) => (
          <MediaTile
            key={`${item.message.id}:${item.message.attachments.indexOf(item.attachment)}`}
            item={item}
            label={`Open ${item.attachment.kind === 'video' ? 'video' : 'photo'} from ${chatOf(item.message)}, ${day.format(item.message.timestamp)}`}
            onOpen={() => useStore.getState().setLightbox({ items, index: places.get(item) ?? 0 })}
          />
        ))}
      </div>
    </section>
  ))
})

function ShowInChat({ message }: { message: Message }) {
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label="Show in chat"
      title="Show in chat"
      onClick={() => void useStore.getState().openMessage(message)}
    >
      <MessageSquare size={16} />
    </button>
  )
}

const FileList = memo(function FileList({ messages }: { messages: Message[] }) {
  const items = useMemo<MediaItem[]>(
    () =>
      messages.flatMap((message) =>
        message.attachments
          .filter((a) => a.kind === 'file' || (a.kind === 'audio' && !a.voice))
          .map((attachment) => ({ attachment, message })),
      ),
    [messages],
  )
  return byMonth(items, (i) => i.message.timestamp).map((m) => (
    <section key={m.label}>
      <h2 className="section-label">{m.label}</h2>
      {m.items.map((item) => (
        <div
          key={`${item.message.id}:${item.message.attachments.indexOf(item.attachment)}`}
          className="all-files-line"
        >
          <FileLine item={item} items={items} from={chatOf(item.message)} />
          <ShowInChat message={item.message} />
        </div>
      ))}
    </section>
  ))
})

const Links = memo(function Links({ messages }: { messages: Message[] }) {
  const items = useMemo(
    () =>
      messages.flatMap((message) => {
        return [...new Set(fullLinks(message.text))].map((url) => {
          const preview = message.previews?.find((p) => p.url === url)
          return { url, title: preview?.title, message }
        })
      }),
    [messages],
  )
  return byMonth(items, (i) => i.message.timestamp).map((m) => (
    <section key={m.label}>
      <h2 className="section-label">{m.label}</h2>
      {m.items.map(({ url, title, message }) => (
        <div key={`${message.id}:${url}`} className="all-files-line">
          <a className="files-item" href={url} target="_blank" rel="noreferrer">
            <Link2 size={18} aria-hidden="true" />
            <span className="files-text">
              <span className="truncate">
                <bdi>{displayName(title || url)}</bdi>
              </span>
              <span className="truncate">
                <bdi>{chatOf(message)}</bdi> · {day.format(message.timestamp)}
              </span>
            </span>
          </a>
          <ShowInChat message={message} />
        </div>
      ))}
    </section>
  ))
})
