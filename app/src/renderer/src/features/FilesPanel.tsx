import { CloudDownload, Download, Link2, Search } from 'lucide-react'
import { displayName } from '@/lib/files'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { VList } from 'virtua'
import { getClient } from '@/api/session'
import type { Attachment, Message } from '@/api/types'
import { useStore } from '@/store'
import type { MediaItem } from '@/store/types'
import { td } from '@/lib/i18n'
import { linkify, webUrl } from '@/lib/links'
import type { Conversation } from '@/lib/merge'
import { joinNames, networkInfo } from '@/lib/networks'
import { formatFileSize } from '@/lib/time'
import { PanelShell } from './SidePanel'
import { Badge } from './thread-parts/FileCard'
import { whyNotHere } from './thread-parts/missing'
import { LateSpinner } from './thread-parts/Placeholder'
import { saveAttachments } from './thread-parts/save'
import { useFetch } from './useFetch'
import { isVisual, stageOf } from './viewer/kind'
import { allShared, useShared } from './viewer/shared'
import { MediaTile } from './MediaTile'

type Tab = 'media' | 'links' | 'files'

const SEARCH_MS = 200
/** What the desktop saves in one go, see main/saveMedia.ts. */
const SAVE_AT_ONCE = 500
const month = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' })
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const COLUMNS = 3
/** Not one that is still on the servers or on the phone. */
const isHere = (item: MediaItem): boolean => !item.attachment.state

interface LinkItem {
  url: string
  title?: string
  site?: string
  message: Message
}

function extension(a: Attachment): string {
  const fromName = /\.([a-z0-9]{1,5})$/i.exec(a.name)?.[1]
  return fromName ?? a.mime.split('/')[1]?.split(';')[0] ?? 'bin'
}

type Row =
  | { type: 'month'; id: string; label: string }
  | { type: 'grid'; id: string; cells: { item: MediaItem; index: number }[] }
  | { type: 'link'; id: string; link: LinkItem }
  | { type: 'file'; id: string; item: MediaItem }
  | { type: 'more'; id: string }
  | { type: 'earlier'; id: string }

function monthRows<T>(
  entries: { at: number; entry: T }[],
  make: (entry: T, at: number) => Row[],
): Row[] {
  const rows: Row[] = []
  let current = ''
  for (const { at, entry } of entries) {
    const label = month.format(at)
    if (label !== current) {
      current = label
      rows.push({ type: 'month', id: `month:${label}`, label })
    }
    rows.push(...make(entry, at))
  }
  return rows
}

/** The photos, files and links that these messages hold, newest first. */
export function itemsOf(messages: Message[]) {
  const media: MediaItem[] = []
  const files: MediaItem[] = []
  const links: LinkItem[] = []
  for (const message of messages) {
    for (const attachment of message.attachments) {
      if (isVisual(attachment)) media.push({ attachment, message })
      else if (attachment.kind === 'file' || (attachment.kind === 'audio' && !attachment.voice))
        files.push({ attachment, message })
    }
    const seen = new Set<string>()
    for (const p of message.previews ?? []) {
      if (!webUrl(p.url)) continue
      seen.add(p.url)
      links.push({ url: p.url, title: p.title, site: p.site_name, message })
    }
    for (const part of linkify(message.text)) {
      if (part.type === 'link' && !seen.has(part.href)) {
        seen.add(part.href)
        links.push({ url: part.href, message })
      }
    }
  }
  return { media, files, links }
}

/** What "Save all" saves, and how many there are in all; the rest is not here or too many. */
export function savable(messages: Message[], tab: 'media' | 'files', most = SAVE_AT_ONCE) {
  const all = itemsOf(messages)[tab]
  return { list: all.filter(isHere).slice(0, most), total: all.length }
}

export const savedText = (count: number, total: number): string =>
  count === 1 && total === 1 ? 'Saved' : `Saved ${count} of ${total} files`

/** Escape first empties a search; only the next one closes the panel. */
export function onSearchKey(e: KeyboardEvent, text: string, clear: () => void): void {
  if (e.key !== 'Escape' || !text) return
  e.stopPropagation()
  clear()
}

async function saveAll(chatIds: string[], tab: 'media' | 'files', q: string): Promise<void> {
  const { showToast } = useStore.getState()
  let messages: Message[]
  try {
    messages = await allShared({ kind: tab, q, chatIds })
  } catch {
    return showToast('Could not load older messages', { tone: 'error' })
  }
  // A browser downloads them one by one, so only the desktop has a most.
  const { list, total } = savable(messages, tab, window.atrium ? SAVE_AT_ONCE : Infinity)
  const files = list.map(({ attachment, message }) => ({
    url: getClient().mediaUrl(attachment.url),
    name: attachment.name || `${message.id}-${attachment.id}.${extension(attachment)}`,
  }))
  const tell = (count: number): void =>
    showToast(savedText(count, total), { tone: count === total ? 'done' : 'info' })
  if (files.length === 0) return tell(0)
  if (!window.atrium) {
    if (await saveAttachments(files)) tell(files.length)
    return
  }
  await window.atrium.saveMedia(files).then(
    (count) => {
      if (count !== null) tell(count)
    },
    () => showToast('Could not save the files', { tone: 'error' }),
  )
}

/** The end of the list: coming into view, it asks for what is older. */
function More({ next }: { next: () => void }) {
  useEffect(() => next(), [next])
  return (
    <div className="side-note" role="status">
      <span className="spinner" aria-hidden="true" /> Loading older messages
    </div>
  )
}

/** How many times in a row the network is asked without anything for this list, before it takes a click. */
const LOOKS = 5

/**
 * What is stored here is only the newest part of a chat. At the end of the list this gets older
 * messages from the network, until there is something to show or the chat has no more.
 */
function useEarlier(
  conversation: Conversation,
  lists: Record<Tab, { takeIn: (coming: Promise<unknown>) => Promise<number> }>,
  tab: Tab,
  asked: string,
) {
  const ended = useStore((s) => conversation.chatIds.every((id) => s.historyEnd[id]))
  const [busy, setBusy] = useState(false)
  // Both belong to one list: another tab, search or chat starts again.
  const list = JSON.stringify([conversation.key, tab, asked])
  const [failed, setFailed] = useState('')
  const [looks, setLooks] = useState({ list: '', left: 0 })
  // A search does not ask the network by itself, for every word that is tried.
  const most = asked ? 0 : LOOKS
  const left = looks.list === list ? looks.left : most
  const look = (tries = left): void => {
    if (busy) return
    setBusy(true)
    setFailed('')
    const coming = useStore.getState().fetchHistory(conversation.key)
    Promise.all([lists.media, lists.links, lists.files].map((l) => l.takeIn(coming)))
      .then(
        ([media = 0, links = 0, files = 0]) => {
          const got = { media, links, files }[tab] > 0
          setLooks({ list, left: got ? most : Math.max(0, tries - 1) })
        },
        () => setFailed(list), // the phone is off, or the account is not connected
      )
      .finally(() => setBusy(false))
  }
  return { ended, busy, failed: failed === list, waits: left === 0, look }
}

/** The end of what is here: in view, it looks further back by itself. */
function Earlier({
  from,
  history: { busy, failed, waits, look },
}: {
  from: string
  history: ReturnType<typeof useEarlier>
}) {
  const latest = useRef(look)
  useEffect(() => {
    latest.current = look
  })
  useEffect(() => {
    if (busy || failed || waits) return
    // A moment, so that going through the tabs does not ask the network for each of them.
    const timer = window.setTimeout(() => latest.current(), 350)
    return () => window.clearTimeout(timer)
  }, [busy, failed, waits])
  return (
    <div className="side-note" role="status">
      {!busy && (failed || waits) ? (
        <button type="button" className="btn small-btn" onClick={() => look(LOOKS)}>
          {failed ? 'Could not get older messages. Try again' : 'Look further back'}
        </button>
      ) : (
        <>
          <span className="spinner" aria-hidden="true" /> {`Getting older messages from ${from}…`}
        </>
      )}
    </div>
  )
}

/**
 * One kind of what was shared in this chat, page by page. Every kind is asked for at once, so each
 * tab has its number.
 */
function useChatShared(chats: string, kind: Tab, q: string, ended: boolean) {
  const shared = useShared(kind, q, '', chats)
  const items = useMemo(() => itemsOf(shared.found?.messages ?? []), [shared.found])
  const count = items[kind].length
  // With more to come the number is only what is loaded.
  const label = count ? `${count}${shared.found?.cursor || !ended ? '+' : ''}` : ''
  return { ...shared, items, label }
}

export function FilesPanel({ conversation }: { conversation: Conversation }) {
  const [tab, setTab] = useState<Tab>('media')
  const [text, setText] = useState('')
  const [asked, setAsked] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setAsked(text.trim()), text.trim() ? SEARCH_MS : 0)
    return () => clearTimeout(timer)
  }, [text])
  const chats = conversation.chatIds.join(',')
  const complete = useStore((s) => conversation.chatIds.every((id) => s.historyEnd[id]))
  const shared = {
    media: useChatShared(chats, 'media', asked, complete),
    links: useChatShared(chats, 'links', asked, complete),
    files: useChatShared(chats, 'files', asked, complete),
  }
  const { found, error, next, retry, items } = shared[tab]
  const history = useEarlier(conversation, shared, tab, asked)
  const networks = useStore((s) => s.networks)
  const from = joinNames(conversation.networks.map((id) => networkInfo(networks, id).name))
  const { media, files, links } = items

  const rows = useMemo<Row[]>(() => {
    if (tab === 'media') {
      const indexed = media.map((item, index) => ({
        at: item.message.timestamp,
        entry: { item, index },
      }))
      const rows: Row[] = []
      let current = ''
      let cells: { item: MediaItem; index: number }[] = []
      const flush = (): void => {
        if (cells.length > 0)
          rows.push({
            type: 'grid',
            id: `grid:${cells[0]?.item.message.id}:${cells[0]?.index}`,
            cells,
          })
        cells = []
      }
      for (const { at, entry } of indexed) {
        const label = month.format(at)
        if (label !== current) {
          flush()
          current = label
          rows.push({ type: 'month', id: `month:${label}`, label })
        }
        cells.push(entry)
        if (cells.length === COLUMNS) flush()
      }
      flush()
      return rows
    }
    if (tab === 'links') {
      return monthRows(
        links.map((link) => ({ at: link.message.timestamp, entry: link })),
        (link) => [{ type: 'link', id: `link:${link.message.id}:${link.url}`, link }],
      )
    }
    return monthRows(
      files.map((item) => ({ at: item.message.timestamp, entry: item })),
      (item) => [
        {
          type: 'file',
          id: `file:${item.message.id}:${item.message.attachments.indexOf(item.attachment)}`,
          item,
        },
      ],
    )
  }, [tab, media, links, files])

  const save = (): void => {
    if (tab === 'links') return
    setSaving(true)
    void saveAll(conversation.chatIds, tab, asked).finally(() => setSaving(false))
  }

  const tabs: { id: Tab; label: string }[] = [
    { id: 'media', label: 'Photos and videos' },
    { id: 'links', label: 'Links' },
    { id: 'files', label: 'Files' },
  ]
  const canSave =
    tab !== 'links' && ((tab === 'files' ? files : media).some(isHere) || !!found?.cursor)
  const noun = { media: 'photos or videos', links: 'links', files: 'files' }[tab]
  const more = !!found?.cursor && !error
  // Everything that is here is in the list, and the network may have more.
  const older = !!found && !more && !error && !history.ended
  const listed: Row[] = more
    ? [...rows, { type: 'more', id: 'more' }]
    : older && rows.length > 0
      ? [...rows, { type: 'earlier', id: 'earlier' }]
      : rows

  return (
    <PanelShell
      title="Shared"
      subtitle={conversation.title}
      actions={
        canSave ? (
          <button className="btn small-btn" disabled={saving} onClick={save}>
            <Download size={14} aria-hidden="true" /> Save all
          </button>
        ) : undefined
      }
    >
      <div className="side-tabs" role="tablist" aria-label="Kind of content">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>
            {t.label}
            {shared[t.id].label && <span>{shared[t.id].label}</span>}
          </button>
        ))}
      </div>
      <div className="side-search">
        <label className="side-field">
          <Search size={15} aria-hidden="true" />
          <input
            type="text"
            value={text}
            placeholder="Search by person or name"
            aria-label="Search files"
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => onSearchKey(e, text, () => setText(''))}
          />
        </label>
      </div>
      {listed.length === 0 ? (
        <div className="empty side-empty">
          {error ? (
            <>
              <h2>Could not load older messages</h2>
              <button type="button" className="btn" onClick={retry}>
                Try again
              </button>
            </>
          ) : !found ? (
            <span className="spinner" role="status" aria-label="Loading" />
          ) : older ? (
            <>
              {history.waits && <h2>{asked ? 'Nothing found' : `No ${noun} yet`}</h2>}
              <Earlier from={from} history={history} />
            </>
          ) : asked ? (
            <h2>Nothing found</h2>
          ) : (
            <>
              <h2>No {noun} yet</h2>
              <p>Anything shared in this chat shows up here.</p>
            </>
          )}
        </div>
      ) : (
        <VList className="side-body scroll files-list" data={listed} itemSize={64}>
          {(row) =>
            row.type === 'more' ? (
              <More key={row.id} next={next} />
            ) : row.type === 'earlier' ? (
              <Earlier key={row.id} from={from} history={history} />
            ) : (
              <FileRow key={row.id} row={row} media={media} files={files} />
            )
          }
        </VList>
      )}
      {rows.length > 0 && !more && !older && (
        <p className="side-foot" role="status">
          {error ? (
            <>
              Older messages could not be loaded.{' '}
              <button type="button" className="btn small-btn" onClick={retry}>
                Try again
              </button>
            </>
          ) : (
            'That is everything.'
          )}
        </p>
      )}
    </PanelShell>
  )
}

function FileRow({
  row,
  media,
  files,
}: {
  row: Exclude<Row, { type: 'more' | 'earlier' }>
  media: MediaItem[]
  files: MediaItem[]
}) {
  if (row.type === 'month') return <h3 className="section-label files-month">{row.label}</h3>
  if (row.type === 'grid') {
    return (
      <div className="files-grid">
        {row.cells.map(({ item, index }) => (
          <MediaTile
            key={`${item.message.id}:${index}`}
            item={item}
            label={`Open ${item.attachment.kind === 'video' ? 'video' : 'photo'} from ${day.format(item.message.timestamp)}`}
            onOpen={() => useStore.getState().setLightbox({ items: media, index })}
          />
        ))}
      </div>
    )
  }
  if (row.type === 'link') {
    const { link } = row
    let host = link.url
    try {
      host = new URL(link.url).hostname.replace(/^www\./, '')
    } catch {
      // Keep the address as typed.
    }
    return (
      <a className="files-item" href={link.url} target="_blank" rel="noreferrer">
        <Link2 size={18} aria-hidden="true" />
        <span className="files-text">
          <span className="truncate">
            <bdi>{displayName(link.title || host)}</bdi>
          </span>
          <span className="truncate">
            <bdi>{displayName(link.site || host)}</bdi> · {day.format(link.message.timestamp)}
          </span>
        </span>
      </a>
    )
  }
  return <FileLine item={row.item} items={files} />
}

/** Why a file in a list is not here, or nothing when it is. */
export const lineState = (a: Attachment, error = ''): string =>
  !a.state ? '' : error || whyNotHere(a) || 'Not downloaded yet'

/** A shared file. The viewer goes through all `items` with its arrows; `from` names the chat. */
export function FileLine({
  item,
  items,
  from,
}: {
  item: MediaItem
  items: MediaItem[]
  from?: string
}) {
  const { attachment: a, message } = item
  const get = useFetch(message, a)
  const coming = !!a.state && (a.state === 'queued' || get.asking)
  const state = coming ? 'Downloading…' : lineState(a, get.error)
  const name = displayName(a.name) || 'File'
  const open = (): void =>
    !a.state && stageOf(a) === 'other'
      ? void saveAttachments([a])
      : useStore.getState().setLightbox({ items, index: items.indexOf(item) })
  return (
    <div className="files-item">
      <button type="button" className="files-open" aria-label={`Open ${name}`} onClick={open}>
        <Badge attachment={a} />
        <span className="files-text">
          <span className="truncate">
            <bdi>{name}</bdi>
          </span>
          <span className="truncate">
            {from && (
              <>
                <bdi>{from}</bdi> ·{' '}
              </>
            )}
            {state && <>{td(state)} · </>}
            {a.size !== undefined && `${formatFileSize(a.size)} · `}
            {day.format(message.timestamp)}
          </span>
        </span>
      </button>
      {coming ? (
        <span className="file-end" role="status" aria-label="Downloading…">
          <LateSpinner />
        </span>
      ) : a.state ? (
        a.state !== 'gone' &&
        a.retry_ref && (
          <button
            type="button"
            className="icon-btn"
            aria-label={`Download ${name}`}
            title="Download"
            onClick={get.fetchIt}
          >
            <CloudDownload size={15} />
          </button>
        )
      ) : (
        <button
          type="button"
          className="icon-btn"
          aria-label={`Save ${name}`}
          title="Save"
          onClick={() => void saveAttachments([a])}
        >
          <Download size={15} />
        </button>
      )}
    </div>
  )
}
