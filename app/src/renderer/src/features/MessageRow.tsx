import { ReactionEmoji } from '@/components/ReactionEmoji'
import { reactionName } from '@/lib/customEmoji'
import { glide, setGlide, shiftOf } from '@/lib/glide'
import { haptic } from '@/lib/haptics'
import { t3Installed, useT3 } from '@/lib/t3'
import { MessagesSquare, MoreHorizontal } from 'lucide-react'
import { displayName } from '@/lib/files'
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react'
import type { Message, Reaction, Receipt } from '@/api/types'
import { Avatar } from '@/components/Avatar'
import { Tick } from '@/components/Tick'
import { translate } from '@/lib/ai'
import { avatarColor } from '@/lib/colors'
import { isBigEmoji } from '@/lib/emoji'
import { codeIn } from '@/lib/facts'
import { keysOf, showCombo } from '@/lib/hotkeys'
import { tcore, twho } from '@/lib/i18n'
import { fileGist } from '@/lib/moments'
import { firstNames } from '@/lib/people'
import { favouritesIn } from '@/lib/prefs'
import {
  createSwipe,
  known,
  MESSAGE_ACTIONS,
  SWIPE_AT,
  type MessageAction,
  type MessageGesture,
} from '@/lib/quick'
import { plainText, richText } from '@/lib/richtext'
import { isTouch } from '@/lib/screen'
import { formatClock, formatSpan } from '@/lib/time'
import { createTouchSwipe } from '@/lib/touchSwipe'
import { useStore } from '@/store'
import {
  allows,
  filesOf,
  isFileAction,
  isSettled,
  MESSAGE_META,
  pickFile,
  ROW_EVENT,
  runAction,
  type FileAction,
  type RowRequest,
} from './messageActions'
import { Foldable } from './thread-parts/Foldable'
import { Album, AttachmentList, LinkCard, LocationCard } from './thread-parts/Attachments'
import { CallCard } from './thread-parts/CallCard'
import { ContactCards, ForwardedLabel } from './thread-parts/Contacts'
import { fullDate } from './thread-parts/format'
import { HoverCard, useHoverCard, type CardPerson } from './thread-parts/HoverCard'
import { DeletedMessage } from './thread-parts/Deleted'
import { CodeButton, factsOf } from './thread-parts/Facts'
import { MessageMenu, type MenuMode, type MenuState } from './thread-parts/MessageMenu'
import { hasSecret } from './thread-parts/hooks'
import { openInViewer } from './thread-parts/open'
import { QuotePicture } from './thread-parts/QuotePicture'
import { BotButtons, InviteCard } from './thread-parts/BotButtons'
import { PollView } from './thread-parts/PollView'
import { ReactionList } from './thread-parts/ReactionList'
import { AgentLabel } from './thread-parts/Agents'
import { copyPicture, isPicture, saveAttachments } from './thread-parts/save'
import { SenderCard } from './thread-parts/SenderCard'
import { FailedLine, MetaLine } from './thread-parts/Status'
import { isViewOnce, ViewOnceCard } from './thread-parts/ViewOnce'

export interface MessageRowProps {
  /** Photos that were sent one after the other, this message first: they show as one. */
  album?: Message[]
  message: Message
  firstInGroup?: boolean
  lastInGroup?: boolean
  /**
   * The time of a message without one in its bubble, such as a photo, stands under it; false shows
   * it on hover only.
   */
  timeBelow?: boolean
  /** Show the sender's name above the first message of a group chat. */
  showSender?: boolean
  /** Leave room for the sender's photo (group chats). */
  reserveAvatar?: boolean
  highlighted?: boolean
  /**
   * "timeline" is the main conversation. "panel" is for the thread and find panels: no thread
   * link and no "reply in thread", and `onReply` can take over the reply button.
   */
  context?: 'timeline' | 'panel'
  /** Show delivery state (sent, delivered, read) in the line under the message. */
  showStatus?: boolean
  /** When the other person read it, for the message that shows its state. */
  readAt?: number
  /** Group chats: who has read up to this message. */
  seenBy?: Receipt[]
  /** More deleted messages here can be read, so there is a button for all of them. */
  severalDeleted?: boolean
  onReply?: (message: Message) => void
}

type Translation = { state: 'busy' | 'done' | 'error'; text: string }

/** The empty space beside and around what a message says. */
const BESIDE = '.msg, .msg-body, .msg-line, .msg-content, .msg-meta'

export const MessageRow = memo(function MessageRow(props: MessageRowProps) {
  const {
    message: m,
    album,
    firstInGroup = true,
    lastInGroup = true,
    timeBelow = true,
    showSender = false,
    reserveAvatar = false,
    highlighted = false,
    context = 'timeline',
    showStatus: withStatus = false,
    readAt,
    seenBy,
    severalDeleted = false,
    onReply,
  } = props
  const me = m.sender.is_me
  // Nobody reads a call.
  const showStatus = withStatus && !m.call
  // Memoised rows redraw when the 12/24-hour setting changes, so their times follow it.
  useStore((s) => s.prefs.clock)
  const inOpenThread = useStore((s) => s.side?.type === 'thread' && s.side.root.id === m.id)
  const answering = useStore((s) => context === 'timeline' && s.replyTo?.id === m.id)
  const bigEmoji = useStore((s) => s.prefs.bigEmoji)
  const linkPreviews = useStore((s) => s.prefs.linkPreviews)
  const settled = isSettled(m)
  const row = useRef<HTMLDivElement>(null)
  const bubble = useRef<HTMLDivElement>(null)
  const sender = useRef<HTMLButtonElement>(null)
  const [card, setCard] = useState(false)
  const [menu, setMenu] = useState<MenuState | null>(null)
  // The floating actions do not take up room. Mount them on first use and
  // keep them while the row lives so moving focus into the toolbar is safe.
  const [hasToolbar, setHasToolbar] = useState(false)
  const [translation, setTranslation] = useState<Translation | null>(null)
  const [reacted, setReacted] = useReacted(row)

  const hasPoll = !!m.poll
  const hideText =
    hasPoll ||
    isViewOnce(m) ||
    !!m.call ||
    !!m.contacts?.length ||
    !!m.invite ||
    (!!m.location && (m.text === '' || m.text === m.location.name || /^https?:\/\//.test(m.text)))
  const showBubble = m.deleted || (m.text !== '' && !hideText)
  const big =
    bigEmoji &&
    !m.deleted &&
    !m.reply_to &&
    m.attachments.length === 0 &&
    !m.location &&
    isBigEmoji(m.text)
  const content = useMemo(() => {
    const words = factsOf(m.text, m.timestamp, m.sender.name, {
      type: 'chat',
      id: m.id,
      chat_id: m.chat_id,
    })
    return m.html ? richText(displayName(m.html), words) : plainText(displayName(m.text), words)
  }, [m.html, m.text, m.timestamp, m.sender.name, m.id, m.chat_id])
  const code = useMemo(() => (me || m.deleted ? null : codeIn(m.text)), [me, m.deleted, m.text])

  const selecting = useStore((s) => context === 'timeline' && s.selection !== null)
  const chosen = useStore((s) => context === 'timeline' && !!s.selection?.includes(m.id))
  const choosable = !m.deleted && settled && !isViewOnce(m)
  const choose = (): void => {
    if (!choosable) return
    haptic()
    const ids = (album ?? [m]).map((x) => x.id)
    const now = useStore.getState().selection ?? []
    useStore
      .getState()
      .setSelection(chosen ? now.filter((id) => !ids.includes(id)) : [...now, ...ids])
  }
  // While selecting, a click anywhere in the row ticks it and does nothing else.
  const onClickCapture = (event: ReactMouseEvent): void => {
    if (!selecting || !row.current?.contains(event.target as Node)) return
    event.preventDefault()
    event.stopPropagation()
    choose()
  }

  const selectionText = (): string => {
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || !row.current?.contains(sel.anchorNode)) return ''
    return sel.toString().trim()
  }
  const openMenu = (
    anchor: MenuState['anchor'],
    mode: MenuMode = 'menu',
    attachmentId?: string,
  ): void => setMenu({ anchor, mode, selection: selectionText(), attachmentId })
  /** The photo of an album that a click is about; the row itself for the rest. */
  const [about, setAbout] = useState(m.id)
  const target = album?.find((x) => x.id === about) ?? m

  const onContextMenu = (event: ReactMouseEvent): void => {
    const target = event.target as HTMLElement
    // Events of the floating menu bubble through React, but it is not part of the row.
    if (!row.current?.contains(target) || target.closest('input, audio, video')) return
    // With a mouse a link has a menu of its own. A finger has no other way to this one.
    if (target.closest('a') && !isTouch()) return
    if (m.deleted && m.status !== 'failed') return
    event.preventDefault()
    setAbout((target.closest('[data-of]') as HTMLElement | null)?.dataset.of ?? m.id)
    const attachment = target.closest<HTMLElement>('[data-attachment]')?.dataset.attachment
    openMenu({ x: event.clientX, y: event.clientY }, 'menu', attachment)
  }

  /** Copies, saves or opens what is in this message. False when there is nothing to do that with. */
  const onFiles = (action: FileAction): boolean => {
    if (selecting) return false
    const files = (album ?? [m]).flatMap((x) =>
      filesOf(x).map((attachment) => ({ message: x, attachment })),
    )
    const can = action === 'copyImage' ? files.filter((f) => isPicture(f.attachment)) : files
    if (can.length === 0) return false
    const pointed = row.current?.querySelector<HTMLElement>('[data-attachment]:hover')
    const one = pickFile(can, pointed?.dataset.attachment ?? menu?.attachmentId)
    if (action === 'save') void saveAttachments((one ? [one] : can).map((f) => f.attachment))
    else if (action === 'open') {
      const first = one ?? can[0]!
      openInViewer(first.message, first.attachment)
    } else if (one) void copyPicture(one.attachment)
    else useStore.getState().showToast('Point at the photo that you want to copy')
    return true
  }

  const canDo = (action: Exclude<MessageGesture, 'none'> | MessageAction | 'like'): boolean =>
    !selecting &&
    allows(
      m,
      action === 'like' ? 'react' : action,
      useStore.getState().chats[m.chat_id]?.capabilities,
      { panel: context === 'panel', t3: t3Installed() },
    )
  /** What a gesture or a key asks of this message. A picker opens at the mouse, or at the text. */
  const act = ({ action, emoji = 0 }: RowRequest, at?: { x: number; y: number }): boolean => {
    if (isFileAction(action)) {
      const did = onFiles(action)
      if (did) setMenu(null)
      return did
    }
    if (action === 'translate' || action === 'info') {
      if (selecting || m.deleted || !settled) return false
      if (action === 'translate' && (m.text === '' || isViewOnce(m))) return false
      setMenu(null)
      if (action === 'info') useStore.getState().openDialog({ type: 'message-info', message: m })
      else
        void hasSecret('ai').then((ready) =>
          ready
            ? startTranslation()
            : useStore.getState().showToast('Add your AI key in Settings first.'),
        )
      return true
    }
    // A photo without words has only itself to copy.
    if (action === 'copy' && !canDo('copy')) return onFiles('copyImage')
    if (!canDo(action)) return false
    setMenu(null)
    const s = useStore.getState()
    if (action === 'like') {
      const key = favouritesIn(s.prefs.quickReactions, s.chats[m.chat_id]?.capabilities.reactions)[
        emoji
      ]
      if (key) {
        haptic()
        setReacted()
        void s.toggleReaction(m, key)
      }
    } else if (action === 'react') {
      const box = (bubble.current ?? row.current)?.getBoundingClientRect()
      openMenu(at ?? { x: box?.left ?? 0, y: box?.bottom ?? 0 }, 'react')
    } else if (action === 'select') choose()
    else runAction(m, action, { onReply, selection: selectionText() })
    return true
  }
  const latestAct = useRef(act)
  useEffect(() => {
    latestAct.current = act
  })
  useEffect(() => {
    const el = row.current
    const onAct = (event: Event): void => {
      if (latestAct.current((event as CustomEvent<RowRequest>).detail)) event.preventDefault()
    }
    el?.addEventListener(ROW_EVENT, onAct)
    return () => el?.removeEventListener(ROW_EVENT, onAct)
  }, [])

  const onDoubleClick = (event: ReactMouseEvent): void => {
    const el = event.target as HTMLElement
    if (!row.current?.contains(el) || el.closest('button, a, input')) return
    const { doubleClick, doubleClickText } = useStore.getState().prefs
    const gesture = el.matches(BESIDE)
      ? doubleClick
      : el.closest('.bubble')
        ? doubleClickText
        : 'none'
    if (gesture === 'none' || !canDo(gesture)) return
    // The browser has just selected a word, which is not what this click was about.
    window.getSelection()?.removeAllRanges()
    act({ action: gesture }, { x: event.clientX, y: event.clientY })
  }

  /** What the middle mouse button does here. On a link it keeps its own meaning. */
  const middle = (event: ReactMouseEvent): Exclude<MessageGesture, 'none'> | null => {
    const el = event.target as HTMLElement
    const gesture = useStore.getState().prefs.middleClick
    if (event.button !== 1 || gesture === 'none') return null
    return row.current?.contains(el) && !el.closest('a') && canDo(gesture) ? gesture : null
  }
  const onMouseDown = (event: ReactMouseEvent): void => {
    if (middle(event)) event.preventDefault() // no scrolling with the mouse
  }
  const onAuxClick = (event: ReactMouseEvent): void => {
    const gesture = middle(event)
    if (!gesture) return
    event.preventDefault()
    act({ action: gesture }, { x: event.clientX, y: event.clientY })
  }

  const swipeEnd = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(swipeEnd.current), [])
  const showSwipe = (offset: number, speed = 0): void => {
    const el = row.current
    if (!el) return
    clearTimeout(swipeEnd.current)
    if (offset === 0) {
      if (!el.dataset.swipe) return
      const way = glide(-shiftOf(el.querySelector('.msg-body')), speed)
      setGlide(el, way)
      el.dataset.swipe = 'back'
      swipeEnd.current = setTimeout(() => delete el.dataset.swipe, way.ms)
    } else el.dataset.swipe = Math.abs(offset) >= SWIPE_AT ? 'ready' : 'on'
    el.style.setProperty('--swipe', `${offset}px`)
    el.style.setProperty('--near', String(Math.min(1, Math.abs(offset) / SWIPE_AT)))
  }
  const latestCanDo = useRef(canDo)
  useEffect(() => {
    latestCanDo.current = canDo
  })
  // To the right only, as in other apps on a phone.
  const [touch] = useState(() =>
    createTouchSwipe(
      (direction) =>
        direction === 'right' &&
        useStore.getState().prefs.swipeReply &&
        latestCanDo.current('reply'),
      showSwipe,
      () => latestAct.current({ action: 'reply' }),
    ),
  )
  const onTouch = (event: ReactPointerEvent): void => {
    const el = event.target as HTMLElement
    // Menus of this message are elsewhere on the page; code and sliders move sideways themselves.
    if (row.current?.contains(el) && !el.closest('pre, input, video, [role="slider"]'))
      touch.down(event)
  }

  const swipe = useRef<ReturnType<typeof createSwipe> | null>(null)
  useEffect(() => () => swipe.current?.stop(), [])
  const onWheel = (event: ReactWheelEvent): void => {
    if (event.shiftKey || event.ctrlKey || (event.target as HTMLElement).closest('pre')) return
    if (!useStore.getState().prefs.swipeReply || !canDo('reply')) return
    swipe.current ??= createSwipe(showSwipe, () => latestAct.current({ action: 'reply' }))
    swipe.current.wheel(event.deltaX, event.deltaY)
  }

  const onKeyDown = (event: ReactKeyboardEvent): void => {
    if (event.target !== event.currentTarget) return
    if (
      event.key === 'Enter' ||
      event.key === 'ContextMenu' ||
      (event.key === 'F10' && event.shiftKey)
    ) {
      event.preventDefault()
      const box = (bubble.current ?? row.current)?.getBoundingClientRect()
      if (box) openMenu({ x: box.left + 12, y: box.bottom - 4 })
    }
  }

  const startTranslation = (): void => {
    setTranslation({ state: 'busy', text: '' })
    translate(m.text).then(
      (text) => setTranslation({ state: 'done', text: text.trim() }),
      (error: unknown) =>
        setTranslation({
          state: 'error',
          text: error instanceof Error ? error.message : 'Could not translate this message.',
        }),
    )
  }

  const classes = [
    'msg',
    me ? 'me' : 'them',
    firstInGroup && 'first',
    lastInGroup && 'last',
    highlighted && 'highlighted',
    m.status === 'pending' && 'pending',
    menu && 'menu-open',
    reacted && 'reacted',
    selecting && 'selecting',
    chosen && 'chosen',
    answering && 'answering',
  ]
  const who = me ? 'You' : m.sender.name
  const timeUnder = lastInGroup && timeBelow
  const showMeta = timeUnder || !!m.bookmarked_at || (seenBy?.length ?? 0) > 0 || showStatus

  return (
    <div
      ref={row}
      className={classes.filter(Boolean).join(' ')}
      role="group"
      aria-label={`${who}, ${formatClock(m.timestamp)}`}
      tabIndex={-1}
      data-message={m.id}
      onPointerEnter={(event) => {
        if (event.pointerType !== 'touch') setHasToolbar(true)
      }}
      onFocus={() => setHasToolbar(true)}
      onClickCapture={onClickCapture}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      onMouseDown={onMouseDown}
      onAuxClick={onAuxClick}
      onWheel={onWheel}
      onPointerDown={onTouch}
      onPointerMove={touch.move}
      onPointerUp={touch.up}
      onPointerCancel={touch.cancel}
      onKeyDown={onKeyDown}
    >
      {selecting && (
        <input
          type="checkbox"
          className="msg-check"
          aria-label="Select this message"
          checked={chosen}
          disabled={!choosable}
          onChange={choose}
        />
      )}
      {reserveAvatar && !me && <span className="msg-avatar" />}
      <div className="msg-body">
        {showSender && (
          <button
            ref={sender}
            type="button"
            className="msg-sender"
            style={{ '--sender': avatarColor(m.sender.id) } as CSSProperties}
            aria-expanded={card}
            onClick={() => setCard(!card)}
          >
            <bdi>{displayName(m.sender.name)}</bdi>
          </button>
        )}
        <div className="msg-line">
          {reserveAvatar && !me && lastInGroup && (
            <span className="msg-face">
              <Avatar
                name={m.sender.name}
                seed={m.sender.id}
                url={m.sender.avatar_url}
                size={28}
                zoom
              />
            </span>
          )}
          <div className="msg-content">
            <AgentLabel message={m} />
            <ForwardedLabel message={m} />
            {!m.deleted &&
              (album ? (
                <Album messages={album} />
              ) : (
                <AttachmentList message={m} open={highlighted} />
              ))}
            <ContactCards message={m} />
            <InviteCard message={m} />
            <ViewOnceCard message={m} />
            <CallCard message={m} />
            {!m.deleted && m.location && <LocationCard location={m.location} />}
            {!m.deleted && m.poll && <PollView message={m} />}
            {showBubble && (
              <div
                ref={bubble}
                className={`bubble ${big ? 'big' : ''} ${m.deleted ? 'deleted' : ''}`}
                title={fullDate(m.timestamp)}
              >
                {m.reply_to && !m.deleted && <Quote message={m} />}
                {m.deleted ? (
                  <DeletedMessage message={m} several={severalDeleted} />
                ) : (
                  <Foldable id={m.id} text={m.text} open={highlighted}>
                    {content}
                  </Foldable>
                )}
                {!m.deleted && (m.edited_at || !big) && (
                  <span className="bubble-foot">
                    {!big && (
                      <time className="bubble-time" aria-hidden="true">
                        {formatClock(m.timestamp)}
                      </time>
                    )}
                    {m.edited_at && (
                      <button
                        type="button"
                        className="edited"
                        title={`Edited after ${formatSpan(m.edited_at - m.timestamp)}`}
                        onClick={() =>
                          useStore.getState().openDialog({ type: 'edits', message: m })
                        }
                      >
                        edited
                      </button>
                    )}
                  </span>
                )}
              </div>
            )}
            {code && <CodeButton code={code} />}
            {!m.deleted && m.reply_to && !showBubble && <Quote message={m} standalone />}
            {!m.deleted &&
              linkPreviews &&
              m.previews?.slice(0, 2).map((p) => <LinkCard key={p.url} preview={p} />)}
            <BotButtons message={m} />
          </div>
          {(hasToolbar || menu) && !m.deleted && (settled || m.status === 'failed') && (
            <Toolbar
              message={m}
              context={context}
              onReply={onReply}
              onSelect={choose}
              onReact={setReacted}
              onOpen={(el, mode) => openMenu({ el }, mode)}
            />
          )}
          {!timeUnder && !m.deleted && (
            <time className="msg-time" dateTime={new Date(m.timestamp).toISOString()}>
              {formatClock(m.timestamp)}
            </time>
          )}
        </div>
        {translation && <TranslationView value={translation} onHide={() => setTranslation(null)} />}
        {m.reactions.length > 0 && <Reactions message={m} />}
        {context === 'timeline' && !inOpenThread && (m.thread_count ?? 0) > 0 && (
          <button
            type="button"
            className="thread-link"
            onClick={() => useStore.getState().setSide({ type: 'thread', root: m })}
          >
            <MessagesSquare size={13} aria-hidden="true" />
            {m.thread_count === 1 ? '1 reply' : `${m.thread_count} replies`}
          </button>
        )}
        {m.status === 'failed' && <FailedLine message={m} />}
        {showMeta && !m.deleted && (
          <MetaLine
            message={m}
            withState={showStatus}
            readAt={readAt}
            seenBy={seenBy}
            showTime={timeUnder}
          />
        )}
      </div>
      {card && sender.current && (
        <SenderCard message={m} anchor={sender.current} onClose={() => setCard(false)} />
      )}
      {menu && (
        <MessageMenu
          message={target}
          state={menu}
          context={context}
          onReply={onReply}
          onTranslate={startTranslation}
          onSelect={choose}
          onReact={setReacted}
          onMode={(mode) => setMenu({ ...menu, mode })}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  )
})

/**
 * True from a reaction until you point at the message anew, or move on with the keyboard: the
 * buttons have done their work, and the mouse or the focus is often still on the message.
 */
function useReacted(row: RefObject<HTMLElement | null>): [boolean, () => void] {
  const [reacted, setReacted] = useState(false)
  useEffect(() => {
    if (!reacted) return
    let left = false
    const onPointer = (event: PointerEvent): void => {
      if (!row.current?.contains(event.target as Node)) left = true
      else if (left) setReacted(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (['Tab', 'ArrowUp', 'ArrowDown'].includes(event.key)) setReacted(false)
    }
    document.addEventListener('pointerover', onPointer)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerover', onPointer)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [reacted, row])
  return [reacted, useCallback(() => setReacted(true), [])]
}

function Quote({ message, standalone = false }: { message: Message; standalone?: boolean }) {
  const quoted = message.reply_to
  if (!quoted) return null
  const file = quoted.attachment
  const name = twho(displayName(quoted.sender_name))
  return (
    <button
      type="button"
      className={`quote ${standalone ? 'standalone' : ''}`}
      aria-label={`Go to the message from ${name}`}
      onClick={() =>
        void useStore
          .getState()
          .openMessage({ id: quoted.id, chat_id: quoted.chat_id ?? message.chat_id })
      }
    >
      {file && <QuotePicture key={file.url} attachment={file} />}
      <b className="truncate">
        <bdi>{name}</bdi>
      </b>
      <span className="truncate">
        <bdi>{tcore(displayName(quoted.text || (file ? fileGist(file) : ''))) || 'Attachment'}</bdi>
      </span>
    </button>
  )
}

function TranslationView({ value, onHide }: { value: Translation; onHide: () => void }) {
  const language = useStore((s) => s.prefs.language)
  return (
    <div
      className={`translation ${value.state}`}
      role={value.state === 'error' ? 'alert' : undefined}
    >
      <span className="translation-label">
        {value.state === 'error' ? 'Could not translate' : `Translated to ${language}`}
        <button type="button" className="link-btn" onClick={onHide}>
          Hide
        </button>
      </span>
      {value.state === 'busy' ? (
        <span className="spinner" role="status" aria-label="Translating" />
      ) : (
        <span>{value.text}</span>
      )}
    </div>
  )
}

function Toolbar(props: {
  message: Message
  context: 'timeline' | 'panel'
  onReply?: (message: Message) => void
  onSelect: () => void
  onReact: () => void
  onOpen: (el: HTMLElement, mode: MenuMode) => void
}) {
  const { message, context, onReply, onSelect, onReact, onOpen } = props
  const caps = useStore((s) => s.chats[message.chat_id]?.capabilities)
  const chosen = useStore((s) => s.prefs.hoverButtons)
  const count = useStore((s) => s.prefs.hoverEmoji)
  const quick = useStore((s) => s.prefs.quickReactions)
  const hotkeys = useStore((s) => s.prefs.hotkeys)
  const t3 = useT3()
  const emoji = allows(message, 'react', caps)
    ? favouritesIn(quick, caps?.reactions).slice(0, count)
    : []
  const buttons = known(chosen, MESSAGE_ACTIONS).filter((action) =>
    allows(message, action, caps, { panel: context === 'panel', t3 }),
  )
  return (
    <div
      className="msg-actions"
      style={{ '--n': emoji.length + buttons.length + 1 } as CSSProperties}
    >
      {emoji.map((e) => (
        <button
          key={e}
          type="button"
          className="mini-btn emoji"
          aria-label={`React with ${e}`}
          aria-pressed={message.reactions.some((r) => r.key === e && r.me)}
          onClick={() => {
            onReact()
            void useStore.getState().toggleReaction(message, e)
          }}
        >
          {e}
        </button>
      ))}
      {buttons.map((action) => {
        const { label, icon: Icon, hotkey } = MESSAGE_META[action]
        const keys = hotkey ? showCombo(keysOf(hotkey, hotkeys)) : ''
        const on = action === 'bookmark' && !!message.bookmarked_at
        const name = on ? 'Remove bookmark' : label
        return (
          <button
            key={action}
            type="button"
            className={`mini-btn ${on ? 'on' : ''}`}
            aria-label={name}
            title={keys ? `${name} (${keys})` : name}
            onClick={(e) => {
              if (action === 'react') onOpen(e.currentTarget, 'react')
              else if (action === 'select') onSelect()
              else runAction(message, action, { onReply })
            }}
          >
            <Icon size={15} />
          </button>
        )
      })}
      <button
        type="button"
        className="mini-btn"
        aria-label="More"
        aria-haspopup="menu"
        title="More"
        data-context={context}
        onClick={(e) => onOpen(e.currentTarget, 'menu')}
      >
        <MoreHorizontal size={15} />
      </button>
    </div>
  )
}

/** Who gave this reaction, you first. Until the core answers there are only names. */
const reactors = (r: Reaction): CardPerson[] =>
  (r.people ?? r.senders.map((name, i) => ({ id: `${name}:${i}`, name, me: false })))
    .slice()
    .sort((a, b) => Number(b.me) - Number(a.me))

function Reactions({ message }: { message: Message }) {
  const canReact = useStore((s) => s.chats[message.chat_id]?.capabilities.react ?? false)
  const toggles = useStore((s) => s.prefs.reactionClick === 'toggle') && canReact
  const [open, setOpen] = useState<{ el: HTMLElement; key: string } | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const { card, enter, leave, keep, close } = useHoverCard<string>()
  const hovered = card && message.reactions.find((r) => r.key === card.value)
  return (
    <div className="reactions" ref={box}>
      {message.reactions.map((r) => {
        const who = firstNames(r.senders)
        return (
          <button
            key={r.key}
            type="button"
            aria-pressed={r.me}
            aria-haspopup={toggles ? undefined : 'dialog'}
            onPointerEnter={(event) => enter(event, r.key)}
            onPointerLeave={leave}
            aria-label={`${reactionName(r.key)}, ${r.count}${who ? `: ${who}` : ''}`}
            onClick={(event) => {
              close()
              if (toggles) void useStore.getState().toggleReaction(message, r.key)
              else setOpen({ el: event.currentTarget, key: r.key })
            }}
            // Whatever a click does, the right mouse button tells who it was.
            onContextMenu={(event) => {
              event.preventDefault()
              event.stopPropagation()
              close()
              setOpen({ el: event.currentTarget, key: r.key })
            }}
          >
            <ReactionEmoji value={r.key} />
            {r.count > 1 && <span>{r.count}</span>}
            {toggles && <Tick />}
          </button>
        )
      })}
      {card && hovered && !open && (
        <HoverCard
          place={card.place}
          head={
            <>
              <span className="hover-emoji">
                <ReactionEmoji value={hovered.key} />
              </span>
              {hovered.count === 1 ? '1 reaction' : `${hovered.count} reactions`}
            </>
          }
          people={reactors(hovered)}
          onKeep={keep}
          onLeave={leave}
          onClose={close}
          onAll={() => box.current && setOpen({ el: box.current, key: hovered.key })}
        />
      )}
      {open && message.reactions.length > 0 && (
        <ReactionList
          message={message}
          anchor={open.el}
          start={open.key}
          canReact={canReact}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  )
}
