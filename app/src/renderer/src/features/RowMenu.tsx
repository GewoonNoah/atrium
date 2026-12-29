import { Tick } from '@/components/Tick'
import { useT3 } from '@/lib/t3'
import {
  AppWindow,
  Archive,
  ArchiveRestore,
  BellOff,
  Bot,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Columns2,
  Download,
  Eye,
  EyeOff,
  ListChecks,
  LogOut,
  Mail,
  MailOpen,
  MoreHorizontal,
  PenLine,
  Pin,
  PinOff,
  Plus,
  Settings2,
  ShieldAlert,
  Sparkles,
  Tag,
  Trash2,
  UserCheck,
  UserX,
  Users,
  ArrowDownToLine,
  type LucideIcon,
} from 'lucide-react'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { BottomSheet } from '@/components/BottomSheet'
import { T3Icon } from '@/components/T3Icon'
import { useDismiss } from '@/hooks/useDismiss'
import { usePhone } from '@/hooks/useNarrow'
import { keysOf, showCombo, type HotkeyId } from '@/lib/hotkeys'
import { waitsForAnswer, type Conversation } from '@/lib/merge'
import { privacyOf } from '@/lib/prefs'
import { snoozePresets } from '@/lib/time'
import { safeArea } from '@/lib/safeArea'
import { useStore } from '@/store'
import { LabelIcon } from './labelIcon'
import {
  acceptRequest,
  askAbout,
  can,
  canSplit,
  confirmBlock,
  canDelete,
  confirmDelete,
  confirmLeave,
  exportConversation,
  hasOwnWindow,
  isMentionsOnly,
  muteFor,
  onlyMentions,
  openBeside,
  openOwnWindow,
  toggleLabel,
  toggleRead,
  unmute,
  useAiReady,
} from './chatActions'

type View = 'main' | 'mute' | 'later' | 'labels' | 'more' | 'ai' | 'export'

/** With more labels than this the menu gets too long; the others are in the dialog. */
const LABELS_SHOWN = 10

interface ItemProps {
  icon: LucideIcon
  label: string
  hotkey?: HotkeyId
  checked?: boolean
  danger?: boolean
  more?: boolean
  onClick: () => void
}

function Item({ icon: Icon, label, hotkey, checked, danger, more, onClick }: ItemProps) {
  const custom = useStore((s) => s.prefs.hotkeys)
  const keys = hotkey ? showCombo(keysOf(hotkey, custom)) : ''
  return (
    <button
      type="button"
      className={`menu-item ${danger ? 'danger' : ''}`}
      aria-pressed={checked}
      onClick={onClick}
    >
      <Icon size={15} aria-hidden="true" />
      <span className="truncate">{label}</span>
      {checked && <Check size={14} className="menu-check" aria-hidden="true" />}
      {more ? (
        <ChevronRight size={14} className="menu-more" aria-hidden="true" />
      ) : (
        keys && <span className="hint keys">{keys}</span>
      )}
      {checked !== undefined && <Tick />}
    </button>
  )
}

const Separator = () => <div className="menu-sep" role="separator" />

/** Every action on one chat or person. The same list shows in the inbox, header and details. */
export function ChatMenu({
  conversation: c,
  close,
  inList = false,
  top,
}: {
  conversation: Conversation
  close: () => void
  /** Opened from the inbox, where chats can be selected. */
  inList?: boolean
  /** Shown above the list, such as what does not fit in the header. */
  top?: ReactNode
}) {
  const [view, setView] = useState<View>('main')
  const root = useRef<HTMLDivElement>(null)
  const ai = useAiReady()
  const t3 = useT3()
  const incognito = useStore((s) => !privacyOf(s.prefs, c.key).receipts)
  const s = useStore.getState()
  const done = (run: () => void) => () => {
    close()
    run()
  }

  useEffect(() => {
    if (view !== 'main')
      root.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
  }, [view])

  const back = (title: string, to: View = 'main') => (
    <button type="button" className="menu-item menu-back" onClick={() => setView(to)}>
      <ChevronLeft size={15} aria-hidden="true" />
      <span>{title}</span>
    </button>
  )

  if (view === 'mute') {
    const muted = c.muted || isMentionsOnly(c)
    return (
      <div ref={root}>
        {back('Mute')}
        {muted && <Item icon={BellOff} label="Unmute" onClick={done(() => unmute(c))} />}
        <Item icon={BellOff} label="For 1 hour" onClick={done(() => muteFor(c, 1))} />
        <Item icon={BellOff} label="For 8 hours" onClick={done(() => muteFor(c, 8))} />
        <Item icon={BellOff} label="For 1 week" onClick={done(() => muteFor(c, 24 * 7))} />
        <Item icon={BellOff} label="Until I unmute" onClick={done(() => muteFor(c, null))} />
        {c.kind !== 'dm' && (
          <Item
            icon={BellOff}
            label="Only when I am mentioned"
            checked={isMentionsOnly(c)}
            onClick={done(() => onlyMentions(c, !isMentionsOnly(c)))}
          />
        )}
      </div>
    )
  }

  if (view === 'later') {
    return (
      <div ref={root}>
        {back('Remind me later')}
        {c.snoozedUntil !== null && (
          <Item icon={Clock} label="Bring back now" onClick={done(() => s.unsnooze(c.key))} />
        )}
        {snoozePresets(Date.now()).map((p) => (
          <button
            key={p.id}
            type="button"
            className="menu-item"
            onClick={done(() => s.snooze(p.at, c.key))}
          >
            <Clock size={15} aria-hidden="true" />
            <span>{p.label}</span>
            <span className="hint">{p.hint}</span>
          </button>
        ))}
        <Item
          icon={Clock}
          label="Pick a date and time…"
          onClick={done(() => s.openDialog({ type: 'snooze', key: c.key }))}
        />
      </div>
    )
  }

  if (view === 'labels') {
    const labels = Object.values(s.labels).sort(
      (a, b) => a.position - b.position || a.name.localeCompare(b.name),
    )
    return (
      <div ref={root}>
        {back('Labels')}
        {labels.slice(0, LABELS_SHOWN).map((l) => {
          const on = c.labels.includes(l.id)
          return (
            <button
              key={l.id}
              type="button"
              className="menu-item"
              aria-pressed={on}
              onClick={done(() => void toggleLabel(c, l.id))}
            >
              <LabelIcon label={l} size={15} />
              <span className="truncate">{l.name}</span>
              {on && <Check size={14} className="menu-check" aria-hidden="true" />}
              <Tick />
            </button>
          )
        })}
        {labels.length > 0 && <Separator />}
        <Item
          icon={Plus}
          label="New label…"
          onClick={done(() =>
            s.openDialog({ type: 'label', chat: { key: c.key, labels: c.labels } }),
          )}
        />
        {labels.length > 1 && (
          <Item
            icon={Tag}
            label="Choose several…"
            hotkey="labels"
            onClick={done(() => s.openDialog({ type: 'labels', key: c.key }))}
          />
        )}
      </div>
    )
  }

  if (view === 'export') {
    return (
      <div ref={root}>
        {back('Export chat', 'more')}
        <Item
          icon={Download}
          label="As text (.txt)"
          onClick={done(() => void exportConversation(c, 'txt'))}
        />
        <Item
          icon={Download}
          label="As JSON (.json)"
          onClick={done(() => void exportConversation(c, 'json'))}
        />
      </div>
    )
  }

  if (view === 'ai') {
    return (
      <div ref={root}>
        {back('AI and agents', 'more')}
        {ai && (
          <Item
            icon={Sparkles}
            label="Summarise"
            onClick={done(() => s.openDialog({ type: 'summary', key: c.key }))}
          />
        )}
        {ai && (
          <Item icon={Sparkles} label="Ask about this chat…" onClick={done(() => askAbout(c))} />
        )}
        {t3 && (
          <Item
            icon={T3Icon}
            label="Send to T3 Code…"
            onClick={done(() => s.openDialog({ type: 't3', key: c.key }))}
          />
        )}
        <Item
          icon={Bot}
          label="Agent messages…"
          onClick={done(() => s.openDialog({ type: 'agents', key: c.key }))}
        />
        <Item
          icon={PenLine}
          label="Your writing style…"
          onClick={done(() => s.openDialog({ type: 'style', key: c.key }))}
        />
      </div>
    )
  }

  const dm = c.kind === 'dm'
  const blocked = c.chats.some((chat) => chat.blocked)
  if (view === 'more') {
    return (
      <div ref={root}>
        {back('More')}
        <Item
          icon={incognito ? EyeOff : Eye}
          label="Read privately"
          hotkey="incognito"
          checked={incognito}
          onClick={done(() => s.toggleIncognito(c.key))}
        />
        <Item
          icon={ArrowDownToLine}
          label={c.lowPriority ? 'Back to the inbox' : 'Low priority'}
          hotkey="low"
          onClick={done(() => s.toggleLowPriority(c.key))}
        />
        <Item
          icon={Settings2}
          label="Edit chat…"
          hotkey="editChat"
          onClick={done(() => s.openDialog({ type: 'edit-chat', key: c.key }))}
        />
        <Separator />
        {inList && (
          <Item
            icon={ListChecks}
            label="Select"
            hotkey="select"
            onClick={done(() => s.select(c.key))}
          />
        )}
        {canSplit() && (
          <Item
            icon={Columns2}
            label="Open beside"
            onClick={done(() => openBeside({ view: 'inbox', key: c.key }))}
          />
        )}
        {hasOwnWindow() && (
          <Item
            icon={AppWindow}
            label="Open in own window"
            onClick={done(() => openOwnWindow(c))}
          />
        )}
        {c.inCommunity && (
          <Item
            icon={Users}
            label="Open community"
            onClick={done(() => c.inCommunity && s.openCommunity(c.inCommunity.id))}
          />
        )}
        <Separator />
        <Item icon={Sparkles} label="AI and agents" more onClick={() => setView('ai')} />
        <Item icon={Download} label="Export chat" more onClick={() => setView('export')} />
        {dm && !blocked && can(c, 'block') && (
          <>
            <Separator />
            <Item icon={UserX} label="Block" danger onClick={done(() => confirmBlock(c, false))} />
          </>
        )}
        {dm && !blocked && can(c, 'report') && (
          <Item
            icon={ShieldAlert}
            label="Report and block"
            danger
            onClick={done(() => confirmBlock(c, true))}
          />
        )}
      </div>
    )
  }

  return (
    <div ref={root}>
      {top}
      {c.request && (
        <Item icon={UserCheck} label="Accept request" onClick={done(() => acceptRequest(c))} />
      )}
      <Item
        icon={c.unread > 0 ? MailOpen : Mail}
        label={c.unread > 0 ? 'Mark as read' : 'Mark as unread'}
        hotkey="unread"
        onClick={done(() => toggleRead(c))}
      />
      {waitsForAnswer(c) && (
        <Item icon={Check} label="Done" onClick={done(() => s.markDone(c.key))} />
      )}
      <Item
        icon={c.pinned ? PinOff : Pin}
        label={c.pinned ? 'Unpin' : 'Pin to the top'}
        hotkey="pin"
        onClick={done(() => s.togglePin(c.key))}
      />
      <Item
        icon={c.archived ? ArchiveRestore : Archive}
        label={c.archived ? 'Move to inbox' : 'Archive'}
        hotkey="archive"
        onClick={done(() => (c.archived ? s.unarchive(c.key) : s.archive(c.key)))}
      />
      <Separator />
      <Item icon={BellOff} label="Mute" more onClick={() => setView('mute')} />
      <Item
        icon={Clock}
        label="Remind me later"
        hotkey="later"
        more
        onClick={() => setView('later')}
      />
      <Item icon={Tag} label="Labels" hotkey="labels" more onClick={() => setView('labels')} />
      <Item icon={MoreHorizontal} label="More" more onClick={() => setView('more')} />
      {((!dm && can(c, 'leave')) || canDelete(c)) && <Separator />}
      {!dm && can(c, 'leave') && (
        <Item icon={LogOut} label="Leave group" danger onClick={done(() => confirmLeave(c))} />
      )}
      {canDelete(c) && (
        <Item icon={Trash2} label="Delete chat" danger onClick={done(() => confirmDelete(c))} />
      )}
    </div>
  )
}

interface ContextProps {
  x: number
  y: number
  label: string
  onClose: () => void
  children: ReactNode
}

/** A menu at the pointer, kept inside the window. Arrow keys move, Escape gives focus back. */
export function ContextMenu(props: ContextProps) {
  if (usePhone())
    return (
      <BottomSheet label={props.label} onClose={props.onClose}>
        {props.children}
      </BottomSheet>
    )
  return <MenuAtMouse {...props} />
}

function MenuAtMouse({ x, y, label, onClose, children }: ContextProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState({ left: x, top: y })
  useDismiss(ref, true, onClose)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const place = (): void => {
      // Not its rectangle: that is smaller while it comes up.
      const { offsetWidth: width, offsetHeight: height } = el
      const safe = safeArea()
      setAt({
        left: Math.max(safe.left + 8, Math.min(x, window.innerWidth - safe.right - width - 8)),
        top: Math.max(safe.top + 8, Math.min(y, window.innerHeight - safe.bottom - height - 8)),
      })
    }
    place()
    // Another part of the menu, such as the folders, can be larger.
    const watch = new ResizeObserver(place)
    watch.observe(el)
    return () => watch.disconnect()
  }, [x, y])

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    ref.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true })
    return () => before?.focus?.({ preventScroll: true })
  }, [])

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])]
    const index = items.indexOf(document.activeElement as HTMLElement)
    items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
  }

  return (
    <div
      ref={ref}
      role="group"
      aria-label={label}
      className="menu context"
      style={at}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </div>
  )
}
