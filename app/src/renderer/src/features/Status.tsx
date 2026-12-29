import { CheckCheck, ChevronLeft, ChevronRight, ImageOff, Pause, Play, X } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { getClient } from '@/api/session'
import type { Attachment, Message, NetworkID } from '@/api/types'
import { Avatar } from '@/components/Avatar'
import { NetworkBadge, useNetwork } from '@/components/NetworkBadge'
import { useNow } from '@/hooks/useNow'
import { useStatusGroups } from '@/hooks/useStatusGroups'
import { avatarColor } from '@/lib/colors'
import { displayName } from '@/lib/files'
import { storiesShown } from '@/lib/prefs'
import { plainText } from '@/lib/richtext'
import { statusNetworks, type StatusGroup } from '@/lib/status'
import { formatRelative } from '@/lib/time'
import { useStore } from '@/store'
import { comesWhenSeen } from './thread-parts/missing'
import { LateSpinner } from './thread-parts/Placeholder'
import { srcOf } from './thread-parts/save'
import { VideoPoster } from './thread-parts/VideoPoster'
import { useFetch, useNear } from './useFetch'
import {
  fetchable,
  giveViewerPriority,
  isLost,
  loadTileCover,
  mediaAhead,
  mediaOf,
  nextUp,
  stopOnLeave,
  storyFiles,
} from './statusMedia'

const SHOW_MS = 5000
const RING = 26
const GHOSTS = 12
/** How wide a tile is at most, in CSS pixels. */
const TILE_WIDTH = 200
const HOVER_MS = 200
type StoryFiles = ReturnType<typeof storyFiles>

const paper = (senderId: string): CSSProperties =>
  ({ '--paper': avatarColor(senderId) }) as CSSProperties

function preparePhoto(src: string): void {
  const image = new Image()
  image.fetchPriority = 'low'
  image.src = src
  image.decode().catch(() => undefined)
}

/** Going back puts the playing video in the place of the next one again. */
function rewind(video: HTMLVideoElement | null): void {
  if (!video) return
  video.pause()
  if (video.currentTime) video.currentTime = 0
}

export function StatusPage() {
  const groups = useStatusGroups()
  const busy = useStore((s) => s.statusBusy)
  const shown = useStore((s) => storiesShown(s.prefs))
  const [openId, setOpenId] = useState<string | null>(null)
  const [files] = useState(() => storyFiles((id, ref) => getClient().retryMedia(id, ref)))
  // The order at the moment of opening: looking at someone must not reshuffle who comes next.
  const [order, setOrder] = useState<string[]>([])

  const [failed, setFailed] = useState(false)
  const load = (): void => {
    setFailed(false)
    useStore
      .getState()
      .loadStatuses()
      .catch(() => {
        setFailed(true)
        useStore.getState().showToast('Could not load the updates', { tone: 'error' })
      })
  }
  useEffect(load, [])

  const chosen = useRef<string | null>(null)
  const [showSeen, setShowSeen] = useState(false)
  const networks = useMemo(() => statusNetworks(groups), [groups])
  const wanted = useStore((s) => s.statusNetwork)
  // A network whose last update is gone has no tab any more: then everything shows.
  const network = networks.length > 1 && networks.some((n) => n.id === wanted) ? wanted : null
  const listed = network ? groups.filter((g) => g.network === network) : groups
  const own = listed.filter((g) => g.isMe)
  const fresh = listed.filter((g) => g.firstNew >= 0)
  const seen = listed.filter((g) => !g.isMe && g.firstNew < 0)
  // Going on stays within the part you opened: after the last new one you are done.
  const open = (id: string): void => {
    const part = [own, fresh, seen].find((p) => p.some((g) => g.id === id)) ?? []
    setOrder(part.map((g) => g.id))
    chosen.current = id
    setOpenId(id)
  }
  const seeAll = (): void =>
    useStore.getState().seeStatuses(Object.fromEntries(fresh.map((g) => [g.id, g.latestAt])))
  const current = groups.find((g) => g.id === openId)
  const after = groups.find((g) => g.id === order[order.indexOf(openId ?? '') + 1])
  // Who you chose yourself is done when you leave, also when you did not watch every update. Who
  // came after that by itself keeps what you did not see.
  const leave = (): void => {
    if (current && !current.isMe && current.id === chosen.current)
      useStore.getState().seeStatuses({ [current.id]: current.latestAt })
    chosen.current = null
  }
  const step = (delta: 1 | -1): void => {
    leave()
    const next = order[order.indexOf(openId ?? '') + delta]
    setOpenId(next && groups.some((g) => g.id === next) ? next : null)
  }

  return (
    <main className="page status-page scroll">
      <div className="status-body">
        <header>
          <div className="status-title">
            <h1>Status</h1>
            <div role="status">
              {busy && (
                <span className="status-search">
                  <SearchRing />
                  Looking for new stories…
                </span>
              )}
            </div>
          </div>
          <p>
            {shown
              ? 'WhatsApp updates and Instagram stories from the last 24 hours. People can see that you looked at theirs.'
              : 'WhatsApp updates and Instagram stories from the last 24 hours. Nobody is told that you looked at theirs.'}{' '}
            <button
              type="button"
              className="link-btn"
              onClick={() => useStore.getState().openSettings('privacy', 'story-views')}
            >
              Change
            </button>
          </p>
        </header>
        {networks.length > 1 && (
          <div className="side-tabs" role="tablist" aria-label="Network">
            <button
              type="button"
              role="tab"
              aria-selected={!network}
              onClick={() => useStore.getState().setStatusNetwork(null)}
            >
              All
            </button>
            {networks.map((n) => (
              <NetworkTab key={n.id} id={n.id} fresh={n.fresh} on={n.id === network} />
            ))}
          </div>
        )}
        {groups.length === 0 && busy && <GhostTiles />}
        {groups.length === 0 && !busy && failed && (
          <div className="empty">
            <h2>Could not load the updates</h2>
            <button type="button" className="btn" onClick={load}>
              Try again
            </button>
          </div>
        )}
        {groups.length === 0 && !busy && !failed && (
          <div className="empty">
            <h2>No updates right now</h2>
            <p>When a contact posts a status, it shows up here and not between your chats.</p>
          </div>
        )}
        {fresh.length > 0 && (
          <section>
            <div className="status-part">
              <h2>
                New <span>{fresh.length}</span>
              </h2>
              <button type="button" className="btn" onClick={seeAll}>
                <CheckCheck size={15} /> Mark all as seen
              </button>
            </div>
            <Tiles groups={fresh} files={files} onOpen={open} />
          </section>
        )}
        {fresh.length === 0 && seen.length > 0 && !busy && (
          <p className="status-done">You are up to date.</p>
        )}
        {own.length > 0 && (
          <section>
            <h2>Your updates</h2>
            <Tiles groups={own} files={files} onOpen={open} />
          </section>
        )}
        {seen.length > 0 && (
          <section>
            <h2>
              <button
                type="button"
                className="status-fold"
                aria-expanded={showSeen}
                onClick={() => setShowSeen((v) => !v)}
              >
                <ChevronRight size={16} aria-hidden="true" />
                Seen <span>{seen.length}</span>
              </button>
            </h2>
            {showSeen && <Tiles groups={seen} files={files} onOpen={open} />}
          </section>
        )}
      </div>
      {current && (
        <StatusViewer
          key={current.id}
          group={current}
          files={files}
          after={after}
          onStep={step}
          onClose={() => {
            leave()
            setOpenId(null)
          }}
        />
      )}
    </main>
  )
}

/** Only the updates of one network, with how many people have something new there. */
function NetworkTab({ id, fresh, on }: { id: NetworkID; fresh: number; on: boolean }) {
  const { name } = useNetwork(id)
  return (
    <button
      type="button"
      role="tab"
      aria-selected={on}
      onClick={() => useStore.getState().setStatusNetwork(id)}
    >
      <NetworkBadge id={id} size={16} />
      {name}
      {fresh > 0 && <span>{fresh}</span>}
    </button>
  )
}

/** The ring around a photo, turning while there is nothing to put in it yet. */
function SearchRing() {
  return (
    <svg className="search-ring" viewBox={`0 0 ${RING * 2} ${RING * 2}`} aria-hidden="true">
      <circle cx={RING} cy={RING} r={RING - 3} pathLength={100} />
    </svg>
  )
}

/** The page as it will look, while the first updates are on their way. */
function GhostTiles() {
  return (
    <ul className="status-tiles ghosts" aria-hidden="true">
      {Array.from({ length: GHOSTS }, (_, i) => (
        <li key={i} className="status-ghost" style={{ '--i': i } as CSSProperties}>
          <span className="status-ring">
            <SearchRing />
          </span>
          <span className="ghost-name" />
          <span className="ghost-time" />
        </li>
      ))}
    </ul>
  )
}

interface TileActions {
  files: StoryFiles
  onOpen: (id: string) => void
}

function Tiles({ groups, ...actions }: { groups: StatusGroup[] } & TileActions) {
  const now = useNow()
  return (
    <ul className="status-tiles">
      {groups.map((g) => (
        <Tile key={g.id} group={g} now={now} {...actions} />
      ))}
    </ul>
  )
}

/** One person. The pictures load once the tile gets close to the screen. */
function Tile({ group: g, now, files, onOpen }: { group: StatusGroup; now: number } & TileActions) {
  const { place, near } = useNear<HTMLLIElement>()
  const last = g.items[g.items.length - 1] as Message
  const media = mediaOf(last)
  // The tile shows the latest update, but opening it starts at the first one still to see.
  const first = g.items[Math.max(0, g.firstNew)]
  const [hover, setHover] = useState(false)
  useEffect(() => {
    if (!hover || !first) return
    const photo = mediaAhead(first)
    if (photo?.kind !== 'image') return
    const timer = setTimeout(() => {
      if (!photo.state) preparePhoto(srcOf(photo))
      else if (photo.retry_ref) files.prepare(first.id, photo.retry_ref)
    }, HOVER_MS)
    return () => clearTimeout(timer)
  }, [hover, first, files])
  return (
    <li ref={place}>
      <button
        type="button"
        className="status-tile"
        style={paper(g.id)}
        aria-label={`${displayName(g.name)}, ${g.items.length} ${g.items.length === 1 ? 'update' : 'updates'}, ${g.firstNew >= 0 ? 'new' : 'seen'}`}
        onPointerEnter={(event) => setHover(event.pointerType === 'mouse')}
        onPointerLeave={() => setHover(false)}
        onFocus={(event) => setHover(event.currentTarget.matches(':focus-visible'))}
        onBlur={() => setHover(false)}
        onClick={() => {
          setHover(false)
          onOpen(g.id)
        }}
      >
        {media && near && <Still key={last.id} message={last} media={media} />}
        {!media && <span className="status-words">{displayName(last.text)}</span>}
        <Ring group={g} near={near} />
        <span className={media ? 'status-name on-media' : 'status-name'}>
          <b className="truncate">
            <bdi>{displayName(g.name)}</bdi>
          </b>
          <span>
            <NetworkBadge id={g.network} size={14} /> {formatRelative(g.latestAt, now)}
          </span>
        </span>
      </button>
    </li>
  )
}

/** The picture of a tile: the small cover when there is one, so the file itself can wait. */
function Still({ message, media }: { message: Message; media: Attachment }) {
  const [broken, setBroken] = useState(false)
  const cover = media.cover_url && getClient().mediaUrl(media.cover_url, TILE_WIDTH)
  const load = useCallback(
    (image: HTMLImageElement | null) => {
      if (image && cover) return loadTileCover(image, cover)
    },
    [cover],
  )
  const { fetchIt } = useFetch(message, media)
  const latest = useRef(fetchIt)
  useEffect(() => {
    latest.current = fetchIt
  })
  const wanted = !media.cover_url && comesWhenSeen(media)
  useEffect(() => {
    if (wanted) latest.current()
  }, [wanted])
  if (broken || (!media.cover_url && media.state)) return null
  if (!media.cover_url && media.kind === 'video')
    return <VideoPoster attachment={media} width={TILE_WIDTH} onError={() => setBroken(true)} />
  return (
    <img
      ref={load}
      src={cover ? undefined : srcOf(media, TILE_WIDTH)}
      fetchPriority="low"
      alt=""
      decoding="async"
      draggable={false}
      onError={() => setBroken(true)}
    />
  )
}

/** The photo with a ring in parts, one per update; new ones carry the accent. */
function Ring({ group, near }: { group: StatusGroup; near: boolean }) {
  const count = Math.min(group.items.length, 20)
  const length = 2 * Math.PI * (RING - 2)
  const gap = count > 1 ? Math.min(5, length / count / 3) : 0
  const part = length / count - gap
  const newFrom = group.firstNew < 0 ? count : count - (group.items.length - group.firstNew)
  return (
    <span className="status-ring">
      <Avatar
        name={group.name}
        seed={group.id}
        url={near ? group.avatarUrl : undefined}
        size={40}
      />
      <svg viewBox={`0 0 ${RING * 2} ${RING * 2}`} aria-hidden="true">
        {Array.from({ length: count }, (_, i) => (
          <circle
            key={i}
            cx={RING}
            cy={RING}
            r={RING - 2}
            className={i >= newFrom ? 'new' : undefined}
            strokeDasharray={`${part} ${length - part}`}
            strokeDashoffset={-(i * (part + gap))}
          />
        ))}
      </svg>
    </span>
  )
}

function StatusViewer({
  group,
  files,
  after,
  onStep,
  onClose,
}: {
  group: StatusGroup
  files: StoryFiles
  /** Who comes next. */
  after?: StatusGroup
  onStep: (delta: 1 | -1) => void
  onClose: () => void
}) {
  const [index, setIndex] = useState(() => Math.max(0, group.firstNew))
  const [paused, setPaused] = useState(false)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  /** The update whose file the core was asked for. */
  const [asked, setAsked] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const now = useNow()
  const item = group.items[Math.min(index, group.items.length - 1)] as Message
  const media = mediaOf(item)
  const broken = failed || (!!media && isLost(media, asked === item.id))
  const here = !!media && !media.state
  const calm = useMemo(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches, [])
  useEffect(giveViewerPriority, [])

  const go = useCallback(
    (delta: 1 | -1) => {
      const next = index + delta
      if (next < 0 || next >= group.items.length) {
        onStep(delta)
        return
      }
      setReady(false)
      setFailed(false)
      setIndex(next)
    },
    [index, group.items.length, onStep],
  )
  const latestGo = useRef(go)
  useEffect(() => {
    latestGo.current = go
  }, [go])

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    root.current?.focus()
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    if (!group.isMe) useStore.getState().seeStatuses({ [group.id]: item.timestamp })
  }, [group.id, group.isMe, item.timestamp])

  // Take over the request from the tile or the previous update, if there was one.
  const ref = media && fetchable(media) ? media.retry_ref : undefined
  const openFile = useEffectEvent((ref: string) =>
    files.open(item.id, ref, media?.state === 'failed'),
  )
  useEffect(() => {
    if (!ref || asked === item.id) return
    let left = false
    openFile(ref).then(
      () => !left && setAsked(item.id),
      () => !left && setFailed(true),
    )
    return () => {
      left = true
    }
  }, [item.id, ref, asked])

  // The open file goes first. Once the core has it in the queue, the next one can follow
  // without waiting for this photo to appear or this video to start playing.
  const settled = !media || ready || broken
  const canPrepare = !ref || asked === item.id || broken
  const next = canPrepare ? nextUp(group, index, after) : undefined
  const nextFile = mediaAhead(next)
  const nextRef = nextFile?.state ? nextFile.retry_ref : undefined
  const localNext = nextFile?.state ? undefined : nextFile
  const nextSrc = localNext?.kind === 'image' ? srcOf(localNext) : undefined
  const nextId = next?.id
  useEffect(() => {
    if (nextSrc) preparePhoto(nextSrc)
    else if (nextId && nextRef) files.prepare(nextId, nextRef)
  }, [nextId, nextRef, nextSrc, files])

  // The bar follows the clock (or the video) and moves on at the end. With reduced motion, or
  // when it is paused, you go on yourself.
  const isVideo = media?.kind === 'video' && !broken
  useEffect(() => {
    if (paused || calm || !settled) return
    let frame = 0
    let elapsed = Number(bar.current?.dataset.elapsed ?? 0)
    let last = performance.now()
    const tick = (t: number): void => {
      const el = video.current
      elapsed += t - last
      last = t
      const done =
        isVideo && el ? (el.duration ? el.currentTime / el.duration : 0) : elapsed / SHOW_MS
      if (bar.current) {
        bar.current.style.transform = `scaleX(${Math.min(1, done)})`
        bar.current.dataset.elapsed = String(elapsed)
      }
      if (isVideo ? el?.ended : done >= 1) latestGo.current(1)
      else frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [index, paused, calm, settled, isVideo])

  useEffect(() => {
    const el = video.current
    if (!el) return
    // The next video may already have fired canplay while it was hidden.
    if (el.error) el.load()
    if (el.readyState >= el.HAVE_FUTURE_DATA) setReady(true)
    if (paused) el.pause()
    else void el.play().catch(() => undefined)
  }, [paused, index, here])

  const onKeyDown = (event: ReactKeyboardEvent): void => {
    const act = {
      ArrowRight: () => go(1),
      ArrowLeft: () => go(-1),
      Escape: onClose,
      ' ': () => setPaused((p) => !p),
    }[event.key]
    if (event.key === ' ' && (event.target as HTMLElement).tagName === 'BUTTON') return
    if (act) {
      event.preventDefault()
      act()
    } else if (event.key === 'Tab') {
      const nodes = [...(root.current?.querySelectorAll<HTMLElement>('button') ?? [])]
      const edge = event.shiftKey ? nodes[0] : nodes.at(-1)
      if (document.activeElement !== edge && document.activeElement !== root.current) return
      event.preventDefault()
      ;(event.shiftKey ? nodes.at(-1) : nodes[0])?.focus()
    }
  }

  return (
    <div
      ref={root}
      className="lightbox status-viewer"
      role="dialog"
      aria-modal="true"
      aria-label={`Status of ${displayName(group.name)}, ${index + 1} of ${group.items.length}`}
      tabIndex={-1}
      style={paper(group.id)}
      onKeyDown={onKeyDown}
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      <button
        type="button"
        className="lightbox-nav prev"
        aria-label="Previous"
        onClick={() => go(-1)}
      >
        <ChevronLeft size={24} />
      </button>
      <div className="status-frame">
        <div className="status-bars" aria-hidden="true">
          {group.items.map((m, i) => (
            <span key={m.id} data-done={i < index || (calm && i === index)}>
              {i === index && !calm && <i key={index} ref={bar} />}
            </span>
          ))}
        </div>
        <div className="status-who">
          <Avatar name={group.name} seed={group.id} url={group.avatarUrl} size={32} />
          <b className="truncate">
            <bdi>{displayName(group.name)}</bdi>
          </b>
          <span>{formatRelative(item.timestamp, now)}</span>
          {!calm && (
            <button
              type="button"
              className="icon-btn"
              aria-label={paused ? 'Play' : 'Pause'}
              onClick={() => setPaused((p) => !p)}
            >
              {paused ? <Play size={17} /> : <Pause size={17} />}
            </button>
          )}
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        {media?.cover_url && !broken && !(ready && here) && (
          <img
            key={`cover:${item.id}`}
            ref={stopOnLeave}
            className="status-cover"
            src={getClient().mediaUrl(media.cover_url, TILE_WIDTH)}
            fetchPriority="high"
            alt=""
            draggable={false}
            onError={(event) => (event.currentTarget.hidden = true)}
          />
        )}
        {media && !broken && !ready && <LateSpinner key={`late:${item.id}`} />}
        {broken ? (
          <p className="status-text small">
            <ImageOff size={22} aria-hidden="true" /> This update is no longer available.
          </p>
        ) : media && !here ? null : media?.kind === 'image' ? (
          <img
            key={item.id}
            ref={stopOnLeave}
            src={srcOf(media)}
            fetchPriority="high"
            alt={item.text || 'Photo'}
            draggable={false}
            onLoad={() => setReady(true)}
            onError={() => setFailed(true)}
          />
        ) : media ? (
          <video
            key={item.id}
            ref={video}
            src={srcOf(media)}
            autoPlay={!paused}
            playsInline
            onCanPlay={() => setReady(true)}
            onError={() => setFailed(true)}
          />
        ) : (
          <p className="status-text">
            {plainText(displayName(item.text) || 'This update cannot be shown.')}
          </p>
        )}
        {/* The same video element becomes the player on the next step. A new person gets a new viewer. */}
        {group.items[index + 1] && localNext?.kind === 'video' && (
          <video
            key={nextId}
            ref={rewind}
            src={srcOf(localNext)}
            preload="metadata"
            playsInline
            hidden
          />
        )}
        {media && item.text && (
          <p className="status-caption">{plainText(displayName(item.text))}</p>
        )}
      </div>
      <button type="button" className="lightbox-nav next" aria-label="Next" onClick={() => go(1)}>
        <ChevronRight size={24} />
      </button>
    </div>
  )
}
