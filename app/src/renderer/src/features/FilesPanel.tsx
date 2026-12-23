import { Download, File as FileIcon, Film, Image as ImageIcon, Link2, Play } from 'lucide-react'
import { displayName } from '@/lib/files'
import { useEffect, useMemo, useState } from 'react'
import { VList } from 'virtua'
import { getClient } from '@/api/session'
import type { Attachment, Message } from '@/api/types'
import { useStore } from '@/store'
import type { MediaItem } from '@/store/types'
import { linkify } from '@/lib/links'
import type { Conversation } from '@/lib/merge'
import { formatFileSize } from '@/lib/time'
import { PanelShell } from './SidePanel'
import { saveAttachments } from './thread-parts/save'
import { stageOf } from './viewer/kind'

type Tab = 'media' | 'links' | 'files'

const PAGE = 200
const MAX_PAGES = 1000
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

const worthKeeping = (m: Message): boolean =>
  !m.deleted &&
  (m.attachments.length > 0 || (m.previews?.length ?? 0) > 0 || /https?:\/\/|www\./i.test(m.text))

/** Reads the whole history page by page and keeps only the messages that carry something. */
function useHistory(conversation: Conversation) {
  const idsKey = conversation.chatIds.join(',')
  const [kept, setKept] = useState<Message[]>([])
  const [done, setDone] = useState(false)
  const [failed, setFailed] = useState(false)
  const [checked, setChecked] = useState(0)

  useEffect(() => {
    let live = true
    setKept([])
    setDone(false)
    setFailed(false)
    setChecked(0)
    void (async () => {
      let before: number | undefined
      let total = 0
      try {
        for (let page = 0; page < MAX_PAGES && live; page += 1) {
          const result = await getClient().messages({
            chatIds: idsKey.split(','),
            before,
            limit: PAGE,
          })
          if (!live) return
          total += result.messages.length
          const found = result.messages.filter(worthKeeping)
          setChecked(total)
          if (found.length > 0) {
            setKept((prev) => {
              const known = new Set(prev.map((m) => m.id))
              return [...prev, ...found.filter((m) => !known.has(m.id))]
            })
          }
          before = result.messages[0]?.timestamp
          if (!result.has_more || before === undefined) break
        }
        if (live) setDone(true)
      } catch {
        if (live) setFailed(true)
      }
    })()
    return () => {
      live = false
    }
  }, [idsKey])

  // Messages that arrive while the panel is open show up as well.
  const fresh = useStore((s) => s.messages)
  const messages = useMemo(() => {
    const byId = new Map<string, Message>()
    for (const m of kept) byId.set(m.id, m)
    for (const id of idsKey.split(',')) {
      for (const m of fresh[id] ?? []) {
        if (worthKeeping(m) && m.status !== 'pending') byId.set(m.id, m)
        else if (m.deleted) byId.delete(m.id)
      }
    }
    return [...byId.values()].sort((a, b) => b.timestamp - a.timestamp)
  }, [kept, fresh, idsKey])

  return { messages, done, failed, checked }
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

export function FilesPanel({ conversation }: { conversation: Conversation }) {
  const [tab, setTab] = useState<Tab>('media')
  const { messages, done, failed, checked } = useHistory(conversation)

  const { media, files, links } = useMemo(() => {
    const media: MediaItem[] = []
    const files: MediaItem[] = []
    const links: LinkItem[] = []
    for (const message of messages) {
      for (const attachment of message.attachments) {
        if (attachment.state) continue // not here yet
        if (attachment.kind === 'image' || attachment.kind === 'video')
          media.push({ attachment, message })
        else if (attachment.kind === 'file' || (attachment.kind === 'audio' && !attachment.voice))
          files.push({ attachment, message })
      }
      const seen = new Set<string>()
      for (const p of message.previews ?? []) {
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
  }, [messages])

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
          rows.push({ type: 'grid', id: `grid:${cells[0]?.item.attachment.id}`, cells })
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
      (item) => [{ type: 'file', id: `file:${item.attachment.id}`, item }],
    )
  }, [tab, media, links, files])

  const saveAll = (): void => {
    const list = (tab === 'files' ? files : media)
      .filter(isHere)
      .map(({ attachment, message }) => ({
        url: getClient().mediaUrl(attachment.url),
        name: attachment.name || `${message.id}-${attachment.id}.${extension(attachment)}`,
      }))
    const { showToast } = useStore.getState()
    if (!window.atrium) return void saveAttachments(list)
    window.atrium.saveMedia(list).then(
      (count) => count !== null && showToast(`Saved ${count} ${count === 1 ? 'file' : 'files'}`),
      () => showToast('Could not save the files', { tone: 'error' }),
    )
  }

  const tabs: { id: Tab; label: string; count: number }[] = [
    { id: 'media', label: 'Photos and videos', count: media.length },
    { id: 'links', label: 'Links', count: links.length },
    { id: 'files', label: 'Files', count: files.length },
  ]
  const savable = tab === 'links' ? 0 : (tab === 'files' ? files : media).filter(isHere).length
  const noun = { media: 'photos or videos', links: 'links', files: 'files' }[tab]

  return (
    <PanelShell
      title="Shared"
      subtitle={conversation.title}
      actions={
        savable > 0 ? (
          <button className="btn small-btn" onClick={saveAll}>
            <Download size={14} aria-hidden="true" /> Save all
          </button>
        ) : undefined
      }
    >
      <div className="side-tabs" role="tablist" aria-label="Kind of content">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>
            {t.label}
            {t.count > 0 && <span>{t.count}</span>}
          </button>
        ))}
      </div>
      {rows.length === 0 ? (
        <div className="empty side-empty">
          {failed ? (
            <>
              <h2>Could not load older messages</h2>
              <p>Close this panel and open it again.</p>
            </>
          ) : done ? (
            <>
              <h2>No {noun} yet</h2>
              <p>Anything shared in this chat shows up here.</p>
            </>
          ) : (
            <>
              <span className="spinner" role="status" aria-label="Loading" />
              <p>Looking through older messages…</p>
            </>
          )}
        </div>
      ) : (
        <VList className="side-body scroll files-list" data={rows} itemSize={64}>
          {(row) => <FileRow key={row.id} row={row} media={media} files={files} />}
        </VList>
      )}
      {rows.length > 0 && (
        <p className="side-foot" role="status">
          {failed
            ? 'Older messages could not be loaded.'
            : done
              ? 'That is everything.'
              : `Loading older messages… ${checked} checked`}
        </p>
      )}
    </PanelShell>
  )
}

function FileRow({ row, media, files }: { row: Row; media: MediaItem[]; files: MediaItem[] }) {
  if (row.type === 'month') return <h3 className="section-label files-month">{row.label}</h3>
  if (row.type === 'grid') {
    return (
      <div className="files-grid">
        {row.cells.map(({ item, index }) => {
          const a = item.attachment
          const video = a.kind === 'video'
          return (
            <button
              key={`${item.message.id}:${index}`}
              aria-label={`Open ${video ? 'video' : 'photo'} from ${day.format(item.message.timestamp)}`}
              onClick={() => useStore.getState().setLightbox({ items: media, index })}
            >
              {a.state ? (
                <span className="files-video">
                  {video ? (
                    <Film size={18} aria-hidden="true" />
                  ) : (
                    <ImageIcon size={18} aria-hidden="true" />
                  )}
                </span>
              ) : video ? (
                <span className="files-video">
                  <Play size={18} aria-hidden="true" />
                  {a.duration_ms ? <span>{clock(a.duration_ms)}</span> : null}
                </span>
              ) : (
                <img
                  src={getClient().mediaUrl(a.url, 160)}
                  alt=""
                  loading="lazy"
                  draggable={false}
                />
              )}
            </button>
          )
        })}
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
  const { attachment: a, message } = row.item
  const name = displayName(a.name) || 'File'
  const open = (): void =>
    !a.state && stageOf(a) === 'other'
      ? void saveAttachments([a])
      : useStore.getState().setLightbox({ items: files, index: files.indexOf(row.item) })
  return (
    <div className="files-item">
      <button type="button" className="files-open" aria-label={`Open ${name}`} onClick={open}>
        <FileIcon size={18} aria-hidden="true" />
        <span className="files-text">
          <span className="truncate">
            <bdi>{name}</bdi>
          </span>
          <span className="truncate">
            {a.size !== undefined && `${formatFileSize(a.size)} · `}
            {day.format(message.timestamp)}
          </span>
        </span>
      </button>
      {!a.state && (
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

function clock(ms: number): string {
  const total = Math.round(ms / 1000)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
