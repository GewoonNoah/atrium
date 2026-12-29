import {
  AppWindow,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  File as FileIcon,
  Forward,
  Image as ImageIcon,
  Info,
  MessageSquare,
  Music,
  Play,
  Reply,
  X,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react'
import { Avatar } from '@/components/Avatar'
import { bridgeError } from '@/lib/ai'
import { displayName, readerName } from '@/lib/files'
import { comboOf, findHotkey } from '@/lib/hotkeys'
import { formatClock, formatDayLabel, formatFileSize } from '@/lib/time'
import { useStore } from '@/store'
import type { MediaItem, MediaLightbox } from '@/store/types'
import { allows, replyInChat } from './messageActions'
import { clamp } from './thread-parts/format'
import { copyPicture, isPicture, saveAttachments, srcOf } from './thread-parts/save'
import { VideoPoster } from './thread-parts/VideoPoster'
import { useAhead } from './viewer/ahead'
import { DocumentStage, OtherStage } from './viewer/FileStage'
import { FileDetails } from './viewer/FileDetails'
import { ImageStage } from './viewer/ImageStage'
import { stageOf } from './viewer/kind'
import { useLiveItems } from './viewer/live'
import { PhotoDetails } from './viewer/PhotoDetails'
import { PlayerStage } from './viewer/PlayerStage'
import { shownPicture } from './viewer/preview'
import { WaitingStage } from './viewer/WaitingStage'

const FOCUSABLE =
  'button:not(:disabled), a[href], video[controls], audio[controls], iframe, [tabindex="0"]'
const THUMB_WINDOW = 30
/** A video shows its picture this close to the current one; further away an icon does. */
const THUMB_VIDEOS = 6
const THUMB_WIDTH = 64

const close = (): void => useStore.getState().setLightbox(null)

/** Takes focus while the viewer is open and gives it back afterwards. */
function useViewerFocus(): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    ref.current?.focus()
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true })
    }
  }, [])
  return ref
}

/** Keeps Tab inside the viewer. */
function trapTab(event: ReactKeyboardEvent, root: HTMLElement | null): void {
  const nodes = [...(root?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])]
  const first = nodes[0]
  const last = nodes.at(-1)
  if (event.shiftKey && (document.activeElement === first || document.activeElement === root)) {
    event.preventDefault()
    last?.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first?.focus()
  }
}

export function Viewer() {
  const lightbox = useStore((s) => s.lightbox)
  if (!lightbox) return null
  if ('photo' in lightbox) return <PhotoViewer {...lightbox.photo} />
  return <MediaViewer lightbox={lightbox} />
}

/** The profile photo of a person or group. */
function PhotoViewer({ name, url }: { name: string; url: string }) {
  const ref = useViewerFocus()
  return (
    <div
      ref={ref}
      className="lightbox profile-photo"
      role="dialog"
      aria-modal="true"
      aria-label={`Photo of ${name}`}
      tabIndex={-1}
      onKeyDown={(e) => e.key === 'Tab' && trapTab(e, ref.current)}
    >
      <header className="lightbox-bar">
        <div className="lightbox-who">
          <b className="truncate">{name}</b>
        </div>
        <div className="lightbox-tools">
          <button
            type="button"
            className="icon-btn"
            aria-label="Save"
            title="Save"
            onClick={() => void saveAttachments([{ url, name }])}
          >
            <Download size={18} />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close"
            title="Close"
            onClick={close}
          >
            <X size={18} />
          </button>
        </div>
      </header>
      <ImageStage src={srcOf({ url })} name={name} onBackdrop={close} />
    </div>
  )
}

function MediaViewer({ lightbox }: { lightbox: MediaLightbox }) {
  const [index, setIndex] = useState(lightbox.index)
  const [source, setSource] = useState(lightbox)
  // A new lightbox (opened from elsewhere) starts at its own index.
  if (lightbox !== source) {
    setSource(lightbox)
    setIndex(lightbox.index)
  }
  const ref = useViewerFocus()

  useEffect(() => window.atrium?.onLeaveFile?.(close), [])

  const count = lightbox.items.length
  const at = clamp(index, 0, Math.max(0, count - 1))
  const items = useLiveItems(lightbox.items, at)
  const item = items[at]
  useAhead(items, at)
  const chat = useStore((s) => (item ? s.chats[item.message.chat_id] : undefined))
  const wantsDetails = useStore((s) => s.prefs.viewerDetails)

  const go = useCallback(
    (delta: number) => setIndex((i) => clamp(i + delta, 0, Math.max(0, count - 1))),
    [count],
  )

  // A button that is gone, such as Next on the last one, takes the focus and so the keys with it.
  useEffect(() => {
    if (document.activeElement === document.body) ref.current?.focus()
  }, [at, item?.attachment, ref])

  if (!item) return null
  const { message, attachment } = item
  const stage = stageOf(attachment)
  const file = attachment.kind === 'file'
  // Also when it is not here yet, so its details are those of a photo from the start.
  const photo = stage === 'image' || attachment.kind === 'image'
  const toggleDetails = (): void => useStore.getState().setPref('viewerDetails', !wantsDetails)
  const name =
    displayName(attachment.name) ||
    (file ? 'File' : attachment.kind === 'video' ? 'Video' : 'Photo')
  const sender = message.sender.is_me ? 'You' : message.sender.name

  const onKeyDown = (event: ReactKeyboardEvent): void => {
    if (event.key === 'Tab') {
      trapTab(event, ref.current)
      return
    }
    const mod = event.ctrlKey || event.metaKey
    if (mod && !event.shiftKey && !event.altKey && here) {
      if (event.key === 's') {
        event.preventDefault()
        save()
      } else if (event.key === 'c' && picture && !window.getSelection()?.toString()) {
        event.preventDefault()
        void copyPicture(attachment)
      }
      return
    }
    if (mod || event.altKey) return
    if (event.key.toLowerCase() === 'i') {
      event.preventDefault()
      if (!event.repeat) toggleDetails()
      return
    }
    // Space and the arrows belong to the player and to a text while they have focus.
    if (/^(VIDEO|AUDIO|PRE)$/.test((event.target as HTMLElement).tagName)) return
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: count - 1 }[event.key]
    if (to !== undefined) {
      event.preventDefault()
      setIndex(clamp(to, 0, count - 1))
      return
    }
    // The keys of a message work on the photo that is open too.
    const combo = comboOf(event.nativeEvent)
    const id = combo && findHotkey(combo, useStore.getState().prefs.hotkeys)
    if ((id === 'msgCopy' || id === 'msgCopyImage') && picture) void copyPicture(attachment)
    else if (id === 'msgSave' && here) save()
    else if (id === 'msgForward' && canForward) forward()
    else return
    event.preventDefault()
  }

  const here = !attachment.state
  const key = `${message.id}:${attachment.id || 'waiting'}`
  const picture = here && (isPicture(attachment) || stage === 'image')
  const save = (): void => void saveAttachments([attachment])
  const readable = stage === 'document' ? readerName(name, attachment.name, attachment.mime) : null
  const openWindow = (): void =>
    void window.atrium
      ?.openFile({ url: srcOf(attachment), name: readable ?? attachment.name })
      .then(close)
      .catch((e: unknown) =>
        useStore
          .getState()
          .showToast(bridgeError(e, 'Could not open this file'), { tone: 'error' }),
      )

  const canForward = here && message.status !== 'pending' && message.status !== 'failed'
  const canReply = chat?.kind !== 'status' && allows(message, 'reply', chat?.capabilities)
  const reply = (): void => {
    close()
    replyInChat(message)
  }
  const forward = (): void => {
    close()
    useStore.getState().openDialog({ type: 'forward', message })
  }
  const showInChat = (): void => {
    close()
    void useStore.getState().openMessage(message)
  }

  return (
    <div
      ref={ref}
      className="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`${name}, ${at + 1} of ${count}`}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <header className="lightbox-bar">
        <Avatar
          name={message.sender.name}
          seed={message.sender.id}
          url={message.sender.avatar_url}
          size={32}
        />
        <div className="lightbox-who">
          <b className="truncate">
            {file ? (
              <>
                <bdi>{name}</bdi> · {sender}
              </>
            ) : (
              sender
            )}
          </b>
          <span className="truncate">
            {formatDayLabel(message.timestamp, Date.now())}, {formatClock(message.timestamp)}
            {attachment.size ? ` · ${formatFileSize(attachment.size)}` : ''}
            {count > 1 && ` · ${at + 1} of ${count}`}
          </span>
        </div>
        <div className="lightbox-tools">
          <button
            type="button"
            className="icon-btn lightbox-info"
            aria-label="Details"
            title="Details (I)"
            aria-pressed={wantsDetails}
            onClick={toggleDetails}
          >
            <Info size={18} />
          </button>
          {picture && (
            <button
              type="button"
              className="icon-btn"
              aria-label="Copy image"
              title="Copy image"
              onClick={() => void copyPicture(attachment)}
            >
              <Copy size={18} />
            </button>
          )}
          {readable && window.atrium && (
            <button
              type="button"
              className="icon-btn"
              aria-label="Open in a window"
              title="Open in a window"
              onClick={openWindow}
            >
              <AppWindow size={18} />
            </button>
          )}
          {here && (
            <button
              type="button"
              className="icon-btn"
              aria-label="Save"
              title="Save"
              onClick={save}
            >
              <Download size={18} />
            </button>
          )}
          {canReply && (
            <button
              type="button"
              className="icon-btn"
              aria-label="Reply"
              title="Reply"
              onClick={reply}
            >
              <Reply size={18} />
            </button>
          )}
          {canForward && (
            <button
              type="button"
              className="icon-btn"
              aria-label="Forward"
              title="Forward"
              onClick={forward}
            >
              <Forward size={18} />
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            aria-label="Show in chat"
            title="Show in chat"
            onClick={showInChat}
          >
            <MessageSquare size={18} />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close"
            title="Close"
            onClick={close}
          >
            <X size={18} />
          </button>
        </div>
      </header>

      <div className="lightbox-main">
        <div className="lightbox-body">
          {stage === 'waiting' ? (
            <WaitingStage key={key} attachment={attachment} message={message} />
          ) : stage === 'image' ? (
            <ImageStage
              key={key}
              src={srcOf(attachment)}
              preview={
                attachment.kind === 'image'
                  ? // Else the one the strip below shows.
                    (shownPicture(document.images, attachment.url) ??
                    srcOf(attachment, THUMB_WIDTH))
                  : undefined
              }
              width={attachment.width}
              height={attachment.height}
              name={name}
              onBackdrop={close}
              onSwipe={go}
              onSave={save}
            />
          ) : stage === 'video' || stage === 'audio' ? (
            <PlayerStage
              key={key}
              src={srcOf(attachment)}
              name={name}
              audio={stage === 'audio'}
              onSave={save}
            />
          ) : stage === 'document' ? (
            <DocumentStage key={key} attachment={attachment} onSave={save} />
          ) : (
            <OtherStage key={key} attachment={attachment} onSave={save} />
          )}

          {at > 0 && (
            <button
              type="button"
              className="lightbox-nav prev"
              aria-label="Previous"
              onClick={() => go(-1)}
            >
              <ChevronLeft size={24} />
            </button>
          )}
          {at < count - 1 && (
            <button
              type="button"
              className="lightbox-nav next"
              aria-label="Next"
              onClick={() => go(1)}
            >
              <ChevronRight size={24} />
            </button>
          )}

          {message.text && <p className="lightbox-caption">{message.text}</p>}

          {count > 1 && (
            <div
              className="lightbox-thumbs"
              role="group"
              aria-label={file ? 'All files' : 'All photos and videos'}
            >
              {items.map((it, i) =>
                Math.abs(i - at) > THUMB_WINDOW ? null : (
                  <Thumb
                    key={thumbKey(it, i)}
                    item={it}
                    near={Math.abs(i - at) <= THUMB_VIDEOS}
                    current={i === at}
                    onPick={() => setIndex(i)}
                  />
                ),
              )}
            </div>
          )}
        </div>
        {wantsDetails &&
          (photo ? (
            <PhotoDetails key={`details:${key}`} attachment={attachment} />
          ) : (
            <FileDetails key={`details:${key}`} attachment={attachment} />
          ))}
      </div>
    </div>
  )
}

/**
 * The same for a file before and after it arrives: a new button in its place would lose the focus,
 * and with it the keys of the viewer.
 */
export const thumbKey = (item: MediaItem, i: number): string => `${item.message.id}:${i}`

export function Thumb({
  item,
  current,
  near,
  onPick,
}: {
  item: MediaItem
  current: boolean
  near: boolean
  onPick: () => void
}) {
  const ref = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (current) ref.current?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [current])
  const a = item.attachment
  const [broken, setBroken] = useState(false)
  const stage = stageOf(a)
  const ext = /\.([a-z0-9]{1,4})$/i.exec(a.name)?.[1]?.toUpperCase()
  const Icon =
    a.kind === 'video'
      ? Play
      : a.kind === 'image'
        ? ImageIcon
        : stage === 'audio'
          ? Music
          : FileIcon
  return (
    <button
      ref={ref}
      type="button"
      className="thumb"
      aria-label={displayName(a.name) || (a.kind === 'file' ? 'File' : 'Photo')}
      title={a.kind === 'file' ? displayName(a.name) : undefined}
      aria-current={current || undefined}
      onClick={onPick}
    >
      {stage === 'image' && !broken ? (
        <img
          src={srcOf(a, THUMB_WIDTH)}
          alt=""
          loading="lazy"
          draggable={false}
          onError={() => setBroken(true)}
        />
      ) : stage === 'video' && near ? (
        <>
          <VideoPoster attachment={a} width={THUMB_WIDTH} />
          <Play className="thumb-play" size={14} fill="currentColor" aria-hidden="true" />
        </>
      ) : (
        <span className="thumb-icon">
          <Icon size={16} aria-hidden="true" />
          {a.kind === 'file' && ext && <i>{ext}</i>}
        </span>
      )}
    </button>
  )
}
