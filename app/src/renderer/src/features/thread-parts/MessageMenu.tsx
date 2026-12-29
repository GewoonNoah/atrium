import { useT3 } from '@/lib/t3'
import {
  AlarmClock,
  ChevronLeft,
  ChevronRight,
  ListChecks,
  Bookmark,
  BookmarkMinus,
  Copy,
  Download,
  Forward,
  History,
  Image as ImageIcon,
  Info,
  Languages,
  Mail,
  MessageCircleReply,
  MessagesSquare,
  MoreHorizontal,
  Pencil,
  Plus,
  Reply,
  RotateCcw,
  TextSelect,
  Trash2,
} from 'lucide-react'
import type { ReactNode } from 'react'
import type { Message } from '@/api/types'
import { EmojiGrid } from '@/components/EmojiGrid'
import { Tick } from '@/components/Tick'
import { T3Icon } from '@/components/T3Icon'
import { keysOf, showCombo, type HotkeyId } from '@/lib/hotkeys'
import { removePast } from '@/store/reducers'
import { useStore } from '@/store'
import { favouritesIn } from '@/lib/prefs'
import { canReplyPrivately, replyPrivately } from '../chatActions'
import { allows, copyText, isSettled, runAction } from '../messageActions'
import { Floating, type Anchor } from './Floating'
import { useSecret } from './hooks'
import { MenuPreview } from './MenuPreview'
import { mailMessage } from '../mail/share'
import { copyPicture, isPicture, saveAttachments } from './save'
import { isViewOnce } from './ViewOnce'

export type MenuMode = 'menu' | 'more' | 'react'

export interface MenuState {
  anchor: Anchor
  mode: MenuMode
  /** Text that was selected inside the message when the menu opened. */
  selection: string
  /** The attachment under the mouse when the menu opened. */
  attachmentId?: string
}

interface Props {
  message: Message
  state: MenuState
  context: 'timeline' | 'panel'
  /** Replaces the default reply, for a reply box that is not the main composer. */
  onReply?: (message: Message) => void
  onTranslate: () => void
  onSelect: () => void
  /** A reaction was picked here. */
  onReact: () => void
  onMode: (mode: MenuMode) => void
  onClose: () => void
}

/** What can be done to a message, as the network and the message state allow it. */
export function MessageMenu({
  message,
  state,
  context,
  onReply,
  onTranslate,
  onSelect,
  onReact,
  onMode,
  onClose,
}: Props) {
  const caps = useStore((s) => s.chats[message.chat_id]?.capabilities)
  const privately = useStore((s) => canReplyPrivately(message, s.chats[message.chat_id]))
  const aiReady = useSecret('ai')
  const t3 = useT3()
  const chatKey = useStore((s) => s.activeKey)
  const hotkeys = useStore((s) => s.prefs.hotkeys)
  const quick = useStore((s) => s.prefs.quickReactions)
  // A window with one chat has no place to write a mail.
  const canMail = useStore((s) => !s.soloKey && s.mail.boxes.some((b) => b.kind === 'imap'))
  const { toggleReaction, openDialog } = useStore.getState()

  if (state.mode === 'react') {
    return (
      <Floating
        key="react"
        anchor={state.anchor}
        label="Pick a reaction"
        className="float-picker"
        side="top"
        onClose={onClose}
      >
        <EmojiGrid
          quick
          only={caps?.reactions}
          onPick={(emoji) => {
            onClose()
            onReact()
            void toggleReaction(message, emoji)
          }}
        />
      </Floating>
    )
  }

  const settled = isSettled(message)
  const can = (action: Parameters<typeof allows>[1]): boolean =>
    allows(message, action, caps, { panel: context === 'panel', t3: t3 && !!chatKey })
  const failed = message.status === 'failed'
  const live = !message.deleted
  const hasText = message.text !== '' && !isViewOnce(message)
  const media = message.attachments.filter((a) => !a.state && !a.url.startsWith('blob:'))
  // With more than one, only the picture that was clicked: "copy" cannot mean all of them.
  const target = media.length === 1 ? media[0] : media.find((a) => a.id === state.attachmentId)
  const picture = target && isPicture(target) ? target : undefined

  const run = (action: () => void) => (): void => {
    onClose()
    action()
  }

  const button = (
    id: string,
    icon: ReactNode,
    label: string,
    action: () => void,
    options: { danger?: boolean; hotkey?: HotkeyId } = {},
  ): ReactNode => {
    const keys = options.hotkey ? showCombo(keysOf(options.hotkey, hotkeys)) : ''
    return (
      <button
        key={id}
        type="button"
        role="menuitem"
        className={`menu-item ${options.danger ? 'danger' : ''}`}
        onClick={run(action)}
      >
        {icon} <span className="truncate">{label}</span>
        {keys && <span className="hint keys">{keys}</span>}
      </button>
    )
  }
  const items: ReactNode[] = []
  /** What few people need each day, one click further. */
  const rest: ReactNode[] = []
  const add = (...args: Parameters<typeof button>): void => void items.push(button(...args))
  const addMore = (...args: Parameters<typeof button>): void => void rest.push(button(...args))
  const sep = (id: string): void => {
    items.push(<hr key={id} className="menu-sep" />)
  }

  if (failed && live) {
    add(
      'retry',
      <RotateCcw size={15} />,
      'Try again',
      () => void useStore.getState().retrySend(message),
    )
    sep('s0')
  }
  if (can('reply')) {
    add('reply', <Reply size={15} />, 'Reply', () => runAction(message, 'reply', { onReply }), {
      hotkey: 'reply',
    })
  }
  if (can('thread')) {
    add(
      'thread',
      <MessagesSquare size={15} />,
      'Reply in thread',
      () => runAction(message, 'thread'),
      { hotkey: 'msgThread' },
    )
  }
  if (can('forward')) {
    add('forward', <Forward size={15} />, 'Forward', () => runAction(message, 'forward'), {
      hotkey: 'msgForward',
    })
  }
  if (can('edit')) {
    add('edit', <Pencil size={15} />, 'Edit', () => runAction(message, 'edit'), {
      hotkey: 'msgEdit',
    })
  }
  sep('s1')
  if (live && hasText) {
    add('copy', <Copy size={15} />, 'Copy text', () => copyText(message.text), {
      hotkey: 'msgCopy',
    })
  }
  if (live && state.selection) {
    add('copysel', <TextSelect size={15} />, 'Copy selection', () => copyText(state.selection))
  }
  if (live && picture) {
    add('copyimage', <ImageIcon size={15} />, 'Copy image', () => void copyPicture(picture), {
      hotkey: 'msgCopyImage',
    })
    add('saveimage', <Download size={15} />, 'Save image', () => void saveAttachments([picture]), {
      hotkey: 'msgSave',
    })
  }
  if (live && media.length > (picture ? 1 : 0)) {
    add(
      'save',
      <Download size={15} />,
      media.length > 1 ? 'Save files' : 'Save file',
      () => void saveAttachments(media),
      // The key saves the picture when that is what the menu is about.
      picture ? {} : { hotkey: 'msgSave' },
    )
  }
  sep('s2')
  if (live && settled) {
    add(
      'bookmark',
      message.bookmarked_at ? <BookmarkMinus size={15} /> : <Bookmark size={15} />,
      message.bookmarked_at ? 'Remove bookmark' : 'Bookmark',
      () => runAction(message, 'bookmark'),
      { hotkey: 'msgBookmark' },
    )
    add('remind', <AlarmClock size={15} />, 'Remind me', () => runAction(message, 'remind'), {
      hotkey: 'msgRemind',
    })
  }

  if (privately && settled) {
    addMore(
      'privately',
      <MessageCircleReply size={15} />,
      'Reply privately',
      () => void replyPrivately(message),
    )
  }
  if (canMail && can('forward')) {
    addMore('mail', <Mail size={15} />, 'Send as mail…', () => void mailMessage(message))
  }
  if (can('t3') && chatKey) {
    addMore('t3', <T3Icon size={15} />, 'Send to T3 Code…', () =>
      openDialog({ type: 't3', key: chatKey, message }),
    )
  }
  if (can('select')) {
    addMore('select', <ListChecks size={15} />, 'Select', () => onSelect(), {
      hotkey: 'msgSelect',
    })
  }
  if (live && hasText && aiReady) {
    addMore('translate', <Languages size={15} />, 'Translate', onTranslate, {
      hotkey: 'msgTranslate',
    })
  }
  if (live && message.edited_at) {
    addMore('versions', <History size={15} />, 'Earlier versions', () =>
      openDialog({ type: 'edits', message }),
    )
  }
  if (live && settled) {
    addMore(
      'info',
      <Info size={15} />,
      'Info',
      () => openDialog({ type: 'message-info', message }),
      { hotkey: 'msgInfo' },
    )
  }
  // A page of its own for one or two would only be in the way.
  if (rest.length > 2) {
    items.push(
      <button
        key="more"
        type="button"
        role="menuitem"
        className="menu-item"
        onClick={() => onMode('more')}
      >
        <MoreHorizontal size={15} /> <span className="truncate">More</span>
        <ChevronRight size={14} className="menu-more" aria-hidden="true" />
      </button>,
    )
  } else items.push(...rest)

  sep('s3')
  if (can('delete')) {
    add('delete', <Trash2 size={15} />, 'Delete', () => runAction(message, 'delete'), {
      danger: true,
      hotkey: 'msgDelete',
    })
  }
  if (failed && live) {
    add(
      'discard',
      <Trash2 size={15} />,
      'Discard',
      () =>
        useStore.setState((s) => ({
          messages: dropFailed(s.messages, message),
          past: removePast(s.past, message.id),
        })),
      { danger: true },
    )
  }

  if (state.mode === 'more') {
    return (
      <Floating
        key="more"
        anchor={state.anchor}
        label="Message actions"
        className="float-menu"
        side="bottom"
        onClose={onClose}
      >
        <div role="menu" aria-label="Message actions">
          <button
            type="button"
            role="menuitem"
            className="menu-item menu-back"
            onClick={() => onMode('menu')}
          >
            <ChevronLeft size={15} aria-hidden="true" /> <span>More</span>
          </button>
          {rest}
        </div>
      </Floating>
    )
  }

  const canReact = live && settled && caps?.react
  const trimmed = trimSeparators(items)
  if (!canReact && trimmed.length === 0) return null

  return (
    <Floating
      key="menu"
      anchor={state.anchor}
      label="Message actions"
      className="float-menu"
      side="bottom"
      onClose={onClose}
    >
      {live && <MenuPreview message={message} attachmentId={state.attachmentId} />}
      {canReact && (
        <div className="menu-react">
          {favouritesIn(quick, caps?.reactions).map((e) => {
            const mine = message.reactions.some((r) => r.key === e && r.me)
            return (
              <button
                type="button"
                key={e}
                aria-label={`React with ${e}`}
                aria-pressed={mine}
                onClick={run(() => {
                  onReact()
                  void toggleReaction(message, e)
                })}
              >
                {e}
                <Tick />
              </button>
            )
          })}
          <button type="button" aria-label="More reactions" onClick={() => onMode('react')}>
            <Plus size={16} />
          </button>
        </div>
      )}
      <div role="menu" aria-label="Message actions">
        {trimmed}
      </div>
    </Floating>
  )
}

function trimSeparators(items: ReactNode[]): ReactNode[] {
  const out: ReactNode[] = []
  for (const item of items) {
    const isSep = typeof item === 'object' && item !== null && 'type' in item && item.type === 'hr'
    if (isSep && (out.length === 0 || (out.at(-1) as { type?: string } | undefined)?.type === 'hr'))
      continue
    out.push(item)
  }
  const last = out.at(-1)
  if (typeof last === 'object' && last !== null && 'type' in last && last.type === 'hr') out.pop()
  return out
}

function dropFailed(
  messages: Record<string, Message[]>,
  message: Message,
): Record<string, Message[]> {
  const list = messages[message.chat_id]
  if (!list) return messages
  return { ...messages, [message.chat_id]: list.filter((m) => m.id !== message.id) }
}
