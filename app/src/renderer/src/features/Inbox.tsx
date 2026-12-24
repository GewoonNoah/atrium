import { AccountAvatar } from '@/components/AccountAvatar'
import { AccountTags } from '@/components/AccountTag'
import { viaName } from '@/lib/accounts'
import {
  Archive,
  ArchiveRestore,
  ArrowDownToLine,
  ArrowLeft,
  BarChart3,
  BellOff,
  Camera,
  ChevronRight,
  Clock,
  Check,
  CheckCheck,
  CircleAlert,
  File as FileIcon,
  ListFilter,
  Mail,
  MailOpen,
  MapPin,
  Phone,
  PhoneMissed,
  Megaphone,
  Mic,
  MoreHorizontal,
  Pin,
  PenLine,
  Reply,
  Search,
  Smile,
  SquarePen,
  UserPlus,
  Users,
  Video,
  X,
  type LucideIcon,
} from 'lucide-react'
import { displayName } from '@/lib/files'
import { reactionLine } from '@/lib/notification'
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type WheelEvent,
} from 'react'
import { VList, type VListHandle } from 'virtua'
import { useShallow } from 'zustand/react/shallow'
import type { Label } from '@/api/types'
import { Avatar } from '@/components/Avatar'
import { NetworkBadge } from '@/components/NetworkBadge'
import { Popover } from '@/components/Popover'
import { useAllConversations, useVisibleConversations } from '@/hooks/useConversations'
import { useJumpHints } from '@/hooks/useJumpHints'
import { usePhone } from '@/hooks/useNarrow'
import { useNow } from '@/hooks/useNow'
import { useOnline } from '@/hooks/useOnline'
import { tcore, td } from '@/lib/i18n'
import { healthLines } from '@/lib/health'
import { keysOf, showCombo } from '@/lib/hotkeys'
import { formatShortcut, hasMod } from '@/lib/keys'
import { labelsOf } from '@/lib/labels'
import { isHidden, type Conversation, type InboxTab } from '@/lib/merge'
import { mixRows } from '@/lib/mixed'
import { networkInfo } from '@/lib/networks'
import {
  CHAT_ACTIONS,
  createSwipe,
  known,
  MAX_ROW_ACTIONS,
  SWIPE_AT,
  type ChatGesture,
} from '@/lib/quick'
import { isTouch } from '@/lib/screen'
import { formatRelative, formatWake } from '@/lib/time'
import { touchGesture, type Direction } from '@/lib/touchSwipe'
import { useStore } from '@/store'
import { mixedMail, mixedMore, mixedView } from '@/store/selectors'
import { InboxMailMenu, InboxMailRow } from './mail/InboxMailRow'
import { NetworkStrip } from './NetworkStrip'
import { chatActionLook, chatActionWord, hasOwnWindow, runChatAction } from './chatActions'
import { LabelIcon } from './labelIcon'
import { ChatMenu, ContextMenu } from './RowMenu'
import { showPlace, useOtherComputer } from './sync/elsewhere'
import { useSwipeActions, type SwipeAction, type SwipeSides } from './SwipeActions'

const TABS: { id: InboxTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
  { id: 'later', label: 'Later' },
  { id: 'people', label: 'People' },
]

const MORE: { id: InboxTab; label: string; icon: LucideIcon }[] = [
  { id: 'groups', label: 'Groups', icon: Users },
  { id: 'channels', label: 'Channels', icon: Megaphone },
  { id: 'drafts', label: 'Drafts', icon: PenLine },
  { id: 'unanswered', label: 'Unanswered', icon: Reply },
  { id: 'low', label: 'Low priority', icon: ArrowDownToLine },
  { id: 'requests', label: 'Requests', icon: UserPlus },
  { id: 'archived', label: 'Archived', icon: Archive },
]

const TITLES: Record<InboxTab, string> = {
  all: 'Inbox',
  unread: 'Unread',
  later: 'Later',
  people: 'People',
  groups: 'Groups',
  channels: 'Channels',
  drafts: 'Drafts',
  unanswered: 'Unanswered',
  low: 'Low priority',
  requests: 'Message requests',
  archived: 'Archived',
}

const EMPTY: Record<InboxTab, { title: string; text: string }> = {
  all: { title: 'All clear', text: 'New messages show up here.' },
  unread: { title: 'Nothing unread', text: 'You are up to date.' },
  later: {
    title: 'Nothing for later',
    text: 'Press H on a chat to bring it back at a better time.',
  },
  people: { title: 'No people yet', text: 'Direct chats show up here, one row per person.' },
  groups: { title: 'No groups yet', text: 'Group chats show up here.' },
  channels: {
    title: 'No channels yet',
    text: 'Channels you follow on WhatsApp or Telegram show up here.',
  },
  drafts: { title: 'No drafts', text: 'Messages you started but did not send show up here.' },
  unanswered: {
    title: 'Everyone has an answer',
    text: 'Chats waiting for your reply show up here.',
  },
  low: { title: 'Nothing here', text: 'Low priority chats stay out of your inbox and wait here.' },
  requests: { title: 'No requests', text: 'Messages from people you do not know show up here.' },
  archived: { title: 'No archived chats', text: 'Press E on a chat to archive it.' },
}

/** The same without a keyboard. */
const EMPTY_TOUCH: Partial<typeof EMPTY> = {
  later: {
    title: 'Nothing for later',
    text: 'Hold a chat and pick “Remind me later” to bring it back at a better time.',
  },
  archived: { title: 'No archived chats', text: 'Hold a chat and pick “Archive”.' },
}

type Item =
  | { type: 'mail'; id: string; mail: string }
  | { type: 'quiet'; id: 'requests' | 'low'; count: number }
  /** `at` counts the chats only, for the keys that open one by its number. */
  | { type: 'chat'; id: string; conversation: Conversation; at: number }

interface MenuState {
  about: Conversation | { mail: string }
  x: number
  y: number
}

export function Inbox() {
  const tab = useStore((s) => s.tab)
  const cursorKey = useStore((s) => s.cursorKey)
  const activeKey = useStore((s) => s.activeKey)
  const loaded = useStore((s) => s.loaded)
  const loadError = useStore((s) => s.loadError)
  const networkFilter = useStore((s) => s.networkFilter)
  const accountFilter = useStore((s) => s.accountFilter)
  const accounts = useStore((s) => s.accounts)
  const labelFilter = useStore((s) => s.labelFilter)
  const label = useStore((s) => (s.labelFilter ? s.labels[s.labelFilter] : undefined))
  const networks = useStore((s) => s.networks)
  // Which chats have a draft, not what it says: typing must not render the inbox.
  const draftKeys = useStore((s) => Object.keys(s.drafts).join('\n'))
  const hiddenAccounts = useStore((s) => s.prefs.hiddenAccounts)
  const channelsInInbox = useStore((s) => s.prefs.channelsInInbox)
  const noAccounts = useStore((s) => Object.keys(s.accounts).length === 0)
  const { setTab, setPaletteOpen, loadAll, setNetworkFilter, setLabelFilter } = useStore.getState()
  const all = useAllConversations()
  const visible = useVisibleConversations(all)
  const mixed = useStore((s) => mixedView(s) !== null)
  const mails = useStore(useShallow(mixedMail))
  const moreMail = useStore(mixedMore)
  const unreadMail = useStore((s) =>
    mixedView(s) ? s.mail.boxes.reduce((n, b) => n + b.unread, 0) : 0,
  )
  const unread = useVisibleConversations(all, 'unread').length + unreadMail
  const list = useRef<VListHandle>(null)
  const selecting = useStore((s) => s.selected.length > 0)
  const hints = useJumpHints()
  const phone = usePhone()
  const [menu, setMenu] = useState<MenuState | null>(null)

  const counts = useMemo(() => {
    const drafts = new Set(draftKeys.split('\n'))
    const out = { requests: 0, low: 0, lowUnread: 0, drafts: 0 }
    const hidden = networkFilter || labelFilter ? [] : hiddenAccounts
    for (const c of all) {
      if (isHidden(c, hidden)) continue
      // A channel counts in its own list, not in that of the chats.
      if (!channelsInInbox && (c.kind === 'channel') !== (tab === 'channels')) continue
      const waiting = c.unread > 0 && c.snoozedUntil === null
      if (networkFilter && !c.networks.includes(networkFilter)) continue
      if (accountFilter && !c.accountIds.includes(accountFilter)) continue
      if (drafts.has(c.key)) out.drafts += 1
      if (c.archived) continue
      if (c.request) out.requests += 1
      else if (c.lowPriority) {
        out.low += 1
        if (waiting) out.lowUnread += 1
      }
    }
    return out
  }, [
    all,
    draftKeys,
    networkFilter,
    accountFilter,
    labelFilter,
    hiddenAccounts,
    channelsInInbox,
    tab,
  ])

  const items = useMemo<Item[]>(() => {
    const out: Item[] = []
    if (tab === 'all' && !labelFilter) {
      if (counts.requests > 0) out.push({ type: 'quiet', id: 'requests', count: counts.requests })
      if (counts.lowUnread > 0) out.push({ type: 'quiet', id: 'low', count: counts.lowUnread })
    }
    let at = 0
    for (const row of mixRows(visible, mails, moreMail)) {
      if (row.type === 'mail') out.push({ type: 'mail', id: row.key, mail: row.id })
      else out.push({ type: 'chat', id: row.key, conversation: row.conversation, at: at++ })
    }
    return out
  }, [visible, mails, moreMail, tab, labelFilter, counts])

  useEffect(() => {
    if (mixed) void useStore.getState().loadInboxMail()
  }, [mixed, tab])

  // Mail comes in pages; the next one is read before somebody gets to the end.
  const readAhead = useCallback((): void => {
    const h = list.current
    if (h && h.scrollOffset + h.viewportSize > h.scrollSize - AHEAD)
      void useStore.getState().loadMoreInboxMail()
  }, [])
  useEffect(() => {
    if (!moreMail) return
    const frame = requestAnimationFrame(readAhead)
    return () => cancelAnimationFrame(frame)
  }, [moreMail, items, readAhead])

  const focusKey = useMemo(() => {
    const rows = items.filter((i) => i.type !== 'quiet')
    const shown = (key: string | null): boolean => !!key && rows.some((i) => i.id === key)
    if (shown(cursorKey)) return cursorKey
    if (shown(activeKey)) return activeKey
    return rows[0]?.id ?? null
  }, [items, cursorKey, activeKey])

  const cursorIndex = items.findIndex((i) => i.type !== 'quiet' && i.id === cursorKey)
  useEffect(() => {
    if (cursorIndex < 0) return
    list.current?.scrollToIndex(cursorIndex, { align: 'nearest' })
    // Keyboard users keep their focus on the row the cursor moved to.
    const frame = requestAnimationFrame(() => {
      const root = document.querySelector('.inbox-list')
      if (!root?.contains(document.activeElement)) return
      root.querySelector<HTMLElement>(`[data-key="${CSS.escape(cursorKey ?? '')}"]`)?.focus({
        preventScroll: true,
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [cursorIndex, cursorKey])

  // Stable, so a row only renders again when its own chat changed.
  const openMenu = useCallback(
    (about: Conversation, x: number, y: number) => setMenu({ about, x, y }),
    [],
  )
  const openMailMenu = useCallback(
    (mail: string, x: number, y: number) => setMenu({ about: { mail }, x, y }),
    [],
  )

  const onListKey = (event: KeyboardEvent): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    if (!(event.target instanceof HTMLElement) || !event.target.closest('.row-wrap')) return
    event.preventDefault()
    useStore.getState().moveCursor(event.key === 'ArrowDown' ? 1 : -1)
  }

  const extra = MORE.some((m) => m.id === tab)
  const network = networkFilter ? networkInfo(networks, networkFilter) : null
  const networkTitle =
    network && accountFilter ? viaName(accounts, accountFilter, network.name) : network?.name
  const filtered = extra || !!networkFilter || !!labelFilter
  const title = extra
    ? TITLES[tab]
    : (label?.name ?? networkTitle ?? (tab === 'archived' ? 'Archived' : 'Inbox'))
  const backToAll = (): void => {
    setTab('all')
    setNetworkFilter(null)
    setLabelFilter(null)
  }

  let empty = (isTouch() && EMPTY_TOUCH[tab]) || EMPTY[tab]
  if (label) {
    empty = {
      title: `No chats with ${label.name}`,
      text: 'Add the label to a chat from its menu and it shows up here.',
    }
  } else if (network && tab === 'all') {
    empty = { title: `No ${network.name} chats`, text: 'Chats from this network show up here.' }
  }
  if (!filtered && Object.keys(accounts).every((id) => hiddenAccounts.includes(id))) {
    empty = {
      title: 'Every inbox is hidden',
      text: 'Click the logo of a network to open it, or show it here again from the filter menu.',
    }
  }
  if (noAccounts) {
    empty = { title: 'No chats yet', text: 'Connect an account and your chats show up here.' }
  }

  return (
    <section className="inbox" aria-label="Inbox">
      <div className="inbox-head">
        {filtered || phone ? (
          <div className="inbox-title">
            {filtered && (
              <button
                className="icon-btn small back"
                aria-label="Back to all chats"
                title="Back to all chats"
                onClick={backToAll}
              >
                <ArrowLeft size={16} />
              </button>
            )}
            {label && <LabelIcon label={label} size={18} />}
            {!label &&
              network &&
              (accountFilter ? (
                <AccountAvatar accountId={accountFilter} size={24} />
              ) : (
                <NetworkBadge id={network.id} size={20} />
              ))}
            <h1 className="truncate">{title}</h1>
            {phone && (
              <button
                className="inbox-new"
                aria-label="New chat"
                onClick={() => useStore.getState().openDialog({ type: 'new-chat' })}
              >
                <span className="rail-new">
                  <SquarePen size={16} />
                </span>
              </button>
            )}
          </div>
        ) : (
          <h1 className="sr-only">{title}</h1>
        )}
        <button className="inbox-search" onClick={() => setPaletteOpen(true)}>
          <Search size={15} aria-hidden="true" />
          <span>Search or run…</span>
          {!phone && <span className="kbd">{formatShortcut(['mod', 'K'])}</span>}
        </button>
        {phone && <NetworkStrip />}
        {selecting ? (
          <SelectionBar visible={visible} />
        ) : (
          <div className="tabs" role="group" aria-label="Show">
            {TABS.map((t) => (
              <button key={t.id} aria-pressed={tab === t.id} onClick={() => setTab(t.id)}>
                {t.label}
                {t.id === 'unread' && unread > 0 && (
                  <span className="tab-count">{unread > 99 ? '99+' : unread}</span>
                )}
              </button>
            ))}
            <FilterMenu counts={counts} />
          </div>
        )}
      </div>
      {!loaded && !loadError && <Skeleton />}
      {!loaded && loadError && (
        <div className="empty">
          <h2>Could not load your chats</h2>
          <p>{loadError}</p>
          <button className="btn" onClick={() => void loadAll()}>
            Try again
          </button>
        </div>
      )}
      {loaded && items.length === 0 && (
        <div className="empty">
          <h2>{empty.title}</h2>
          <p>{empty.text}</p>
          {filtered && (
            <button className="btn" onClick={backToAll}>
              Show all chats
            </button>
          )}
        </div>
      )}
      {loaded && items.length > 0 && (
        <VList
          ref={list}
          className="inbox-list scroll"
          data={items}
          itemSize={62}
          onKeyDown={onListKey}
          onScroll={mixed ? readAhead : undefined}
        >
          {(item) =>
            item.type === 'quiet' ? (
              <QuietRow key={item.id} id={item.id} count={item.count} />
            ) : item.type === 'mail' ? (
              <InboxMailRow
                key={item.id}
                id={item.mail}
                tabbable={item.id === focusKey}
                onMenu={openMailMenu}
              />
            ) : (
              <Row
                key={item.id}
                conversation={item.conversation}
                tabbable={item.id === focusKey}
                jump={hints ? jumpNumber(item.at) : 0}
                onMenu={openMenu}
              />
            )
          }
        </VList>
      )}
      <Health />
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={'mail' in menu.about ? 'Actions for this mail' : `Actions for ${menu.about.title}`}
          onClose={() => setMenu(null)}
        >
          {'mail' in menu.about ? (
            <InboxMailMenu id={menu.about.mail} close={() => setMenu(null)} />
          ) : (
            <ChatMenu inList conversation={menu.about} close={() => setMenu(null)} />
          )}
        </ContextMenu>
      )}
    </section>
  )
}

/** How far from the end the next mail is read. */
const AHEAD = 900

/** 1 to 9 for the chats that Ctrl or Cmd with that number opens, otherwise 0. */
const jumpNumber = (index: number): number => (index < 9 ? index + 1 : 0)

/** Takes the place of the tabs while chats are selected. */
function SelectionBar({ visible }: { visible: Conversation[] }) {
  const selected = useStore((s) => s.selected)
  const { changeSelected, clearSelection } = useStore.getState()
  const picked = visible.filter((c) => selected.includes(c.key))
  const archived = picked.length > 0 && picked.every((c) => c.archived)
  const muted = picked.length > 0 && picked.every((c) => c.muted)
  const archiveLabel = archived ? 'Move to inbox' : 'Archive'
  const muteLabel = muted ? 'Unmute' : 'Mute'
  return (
    <div className="select-bar" role="toolbar" aria-label="Selected chats">
      <span role="status">{picked.length} selected</span>
      <button
        className="icon-btn small"
        aria-label="Mark as read"
        title="Mark as read"
        disabled={picked.every((c) => c.unread === 0)}
        onClick={() => changeSelected('read')}
      >
        <MailOpen size={16} />
      </button>
      <button
        className="icon-btn small"
        aria-label={muteLabel}
        title={muteLabel}
        onClick={() => changeSelected('mute')}
      >
        <BellOff size={16} />
      </button>
      <button
        className="icon-btn small"
        aria-label={archiveLabel}
        title={archiveLabel}
        onClick={() => changeSelected('archive')}
      >
        {archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
      </button>
      <button
        className="icon-btn small"
        aria-label="Clear selection"
        title="Clear selection (Esc)"
        onClick={clearSelection}
      >
        <X size={16} />
      </button>
    </div>
  )
}

function FilterMenu({ counts }: { counts: { requests: number; low: number; drafts: number } }) {
  const tab = useStore((s) => s.tab)
  const accounts = useStore((s) => s.accounts)
  const networks = useStore((s) => s.networks)
  const hiddenAccounts = useStore((s) => s.prefs.hiddenAccounts)
  const hasMail = useStore((s) => s.mail.boxes.length > 0)
  const mailInInbox = useStore((s) => s.prefs.mailInInbox)
  const { setTab, archiveRead, readAll, toggleAccountHidden, setPref } = useStore.getState()
  const inboxes = Object.values(accounts)
    .map((a) => ({
      id: a.id,
      name: viaName(accounts, a.id, networkInfo(networks, a.network).name),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
  const active = MORE.find((m) => m.id === tab)
  const hints: Partial<Record<InboxTab, number>> = {
    requests: counts.requests,
    low: counts.low,
    drafts: counts.drafts,
  }
  const canTidy = ['all', 'unread', 'people', 'groups', 'channels', 'unanswered', 'low'].includes(
    tab,
  )
  return (
    <Popover
      label="More filters"
      align="end"
      trigger={(p) => (
        <button
          className="tab-more"
          aria-pressed={!!active}
          aria-label={active ? `Filter: ${active.label}` : 'More filters'}
          title="More filters"
          {...p}
        >
          {active ? (
            <>
              <active.icon size={14} aria-hidden="true" /> <span>{active.label}</span>
            </>
          ) : (
            <ListFilter size={15} aria-hidden="true" />
          )}
        </button>
      )}
    >
      {(close) => (
        <>
          {MORE.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              className="menu-item"
              role="menuitemradio"
              aria-checked={tab === id}
              onClick={() => {
                close()
                setTab(tab === id ? 'all' : id)
              }}
            >
              <Icon size={15} aria-hidden="true" />
              <span>{label}</span>
              {tab === id ? (
                <Check size={14} className="menu-check" aria-hidden="true" />
              ) : (
                !!hints[id] && <span className="hint">{hints[id]}</span>
              )}
            </button>
          ))}
          <div className="menu-sep" role="separator" />
          <button
            className="menu-item"
            disabled={!canTidy}
            onClick={() => {
              close()
              archiveRead()
            }}
          >
            <Archive size={15} aria-hidden="true" />
            <span>Archive all read</span>
          </button>
          <button
            className="menu-item"
            onClick={() => {
              close()
              readAll()
            }}
          >
            <CheckCheck size={15} aria-hidden="true" />
            <span>Mark all as read</span>
          </button>
          {(inboxes.length > 0 || hasMail) && (
            <>
              <div className="menu-sep" role="separator" />
              <div className="section-label menu-title">Show in All chats</div>
              <div className="menu-inboxes scroll" role="group" aria-label="Show in All chats">
                {hasMail && (
                  <button
                    className="menu-item"
                    role="menuitemcheckbox"
                    aria-checked={mailInInbox}
                    onClick={() => setPref('mailInInbox', !mailInInbox)}
                  >
                    <Mail size={16} aria-hidden="true" />
                    <span className="truncate">Mail</span>
                    {mailInInbox && <Check size={14} className="menu-check" aria-hidden="true" />}
                  </button>
                )}
                {inboxes.map(({ id, name }) => {
                  const shown = !hiddenAccounts.includes(id)
                  return (
                    <button
                      key={id}
                      className="menu-item"
                      role="menuitemcheckbox"
                      aria-checked={shown}
                      onClick={() => toggleAccountHidden(id)}
                    >
                      <AccountAvatar accountId={id} size={22} />
                      <span className="truncate">{name}</span>
                      {shown && <Check size={14} className="menu-check" aria-hidden="true" />}
                    </button>
                  )
                })}
              </div>
            </>
          )}
        </>
      )}
    </Popover>
  )
}

function QuietRow({ id, count }: { id: 'requests' | 'low'; count: number }) {
  const requests = id === 'requests'
  const Icon = requests ? UserPlus : ArrowDownToLine
  const text = requests
    ? `${count} message ${count === 1 ? 'request' : 'requests'}`
    : `${count} low priority ${count === 1 ? 'chat' : 'chats'} with new messages`
  return (
    <div className="row-wrap">
      <button className="row-quiet" onClick={() => useStore.getState().setTab(id)}>
        <Icon size={15} aria-hidden="true" />
        <span className="truncate">{text}</span>
        <ChevronRight size={14} aria-hidden="true" />
      </button>
    </div>
  )
}

function Skeleton() {
  return (
    <div className="inbox-list skeleton" aria-label="Loading chats">
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="row">
          <span className="bone" style={{ width: 40, height: 40, borderRadius: '50%' }} />
          <span className="row-text">
            <span className="bone" style={{ width: `${40 + ((i * 17) % 30)}%`, height: 12 }} />
            <span className="bone" style={{ width: `${60 + ((i * 23) % 35)}%`, height: 10 }} />
          </span>
        </div>
      ))}
    </div>
  )
}

const KINDS: [RegExp, LucideIcon][] = [
  [/^Missed (video )?call$/, PhoneMissed],
  [/^(Voice|Video|Group|Incoming( video)?) call$/, Phone],
  [/^Photo\b/, Camera],
  [/^Video\b/, Video],
  [/^(Voice message|Audio)\b/, Mic],
  [/^Sticker\b/, Smile],
  [/^File\b/, FileIcon],
  [/^Poll\b/, BarChart3],
  [/^Location\b/, MapPin],
]

function previewOf(c: Conversation, typing: string | undefined) {
  if (typing)
    return {
      text: c.kind === 'dm' ? 'typing…' : `${typing} is typing…`,
      icon: null,
      sent: undefined,
    }
  if (c.lastReaction)
    return { text: reactionLine(c.lastReaction, c.kind), icon: null, sent: undefined }
  const last = c.lastMessage
  if (!last) return { text: '', icon: null, sent: undefined }
  const body = last.text.replace(/\s+/g, ' ').trim()
  const icon = KINDS.find(([pattern]) => pattern.test(body))?.[1] ?? null
  const shown = tcore(body)
  const call = icon === Phone || icon === PhoneMissed
  const who = last.is_me
    ? last.status || call
      ? ''
      : 'You: '
    : c.kind === 'dm'
      ? ''
      : `${(last.sender_name || '').split(' ')[0] ?? ''}: `.replace(/^: $/, '')
  return {
    text: displayName(`${who}${shown}`),
    icon,
    sent: last.is_me && !call ? last.status : undefined,
  }
}

const SENT = {
  pending: { icon: Clock, label: 'Sending' },
  sent: { icon: Check, label: 'Sent' },
  delivered: { icon: CheckCheck, label: 'Delivered' },
  read: { icon: CheckCheck, label: 'Read' },
  failed: { icon: CircleAlert, label: 'Not sent' },
}

/** In front of your own last message, instead of "You:": how far it got. */
function SentMark({ state }: { state: keyof typeof SENT }) {
  const { icon: Icon, label } = SENT[state]
  return <Icon size={13} className={`row-kind sent ${state}`} aria-label={`You, ${label}`} />
}

interface RowProps {
  conversation: Conversation
  tabbable: boolean
  /** The number that opens this chat, shown while Ctrl or Cmd is held. 0 for none. */
  jump: number
  onMenu: (c: Conversation, x: number, y: number) => void
}

const Row = memo(function Row({ conversation: c, tabbable, jump, onMenu }: RowProps) {
  const active = useStore((s) => s.activeKey === c.key && s.view === 'inbox')
  const cursor = useStore((s) => s.cursorKey === c.key)
  const selected = useStore((s) => s.selected.includes(c.key))
  const [dropping, setDropping] = useState(false)
  const compact = useStore((s) => s.prefs.compact)
  const draft = useStore((s) => s.drafts[c.key]?.text)
  const labelsById = useStore((s) => s.labels)
  const typing = useStore((s) => {
    const chatId = c.chatIds.find((id) => s.typing[id])
    return chatId ? s.typing[chatId]?.senderName : undefined
  })
  const now = useNow()
  const reminded = useStore((s) =>
    Object.values(s.reminders).some((r) => r.at > now && c.chatIds.includes(r.chat_id)),
  )
  const labels = useMemo(() => labelsOf(c.labels, labelsById), [c.labels, labelsById])
  const preview = previewOf(c, typing)
  const draftText = draft?.replace(/\s+/g, ' ').trim()
  const PreviewIcon = preview.icon
  const title = c.title || 'Unnamed chat'

  const openMenuAt = (x: number, y: number): void => onMenu(c, x, y)
  const onContext = (event: MouseEvent): void => {
    event.preventDefault()
    openMenuAt(event.clientX, event.clientY)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return
    event.preventDefault()
    const box = event.currentTarget.getBoundingClientRect()
    openMenuAt(box.left + 48, box.top + box.height / 2)
  }

  const onClick = (event: MouseEvent): void => {
    const s = useStore.getState()
    // Once some are selected a plain click goes on selecting, so a slip never loses the rest.
    if (event.shiftKey || hasMod(event) || s.selected.length > 0) s.select(c.key, event.shiftKey)
    else s.openConversation(c.key)
  }
  const hasFiles = (event: DragEvent): boolean => event.dataTransfer.types.includes('Files')

  const gesture = (which: ChatGesture): void => {
    if (which !== 'none') runChatAction(c, which)
  }
  const fingers = useSwipeActions(() =>
    swipeSides(c, () => {
      const box = wrap.current?.getBoundingClientRect()
      openMenuAt((box?.right ?? 0) - 8, box?.bottom ?? 0)
    }),
  )
  const wrap = fingers.props.ref
  const [swiped, setSwiped] = useState<Exclude<ChatGesture, 'none'> | null>(null)
  const [side, setSide] = useState<'left' | 'right'>('left')
  const latestGesture = useRef(gesture)
  useEffect(() => {
    latestGesture.current = gesture
  })
  const showSwipe = (offset: number, bound: (direction: 'left' | 'right') => ChatGesture): void => {
    const direction = offset < 0 ? 'left' : 'right'
    const action = offset === 0 ? 'none' : bound(direction)
    const on = action !== 'none'
    wrap.current?.style.setProperty('--swipe', on ? `${offset}px` : '0px')
    wrap.current?.classList.toggle('swipe-ready', on && Math.abs(offset) >= SWIPE_AT)
    if (on) setSide(direction)
    setSwiped(on ? action : null)
  }
  const swipe = useRef<ReturnType<typeof createSwipe> | null>(null)
  useEffect(() => () => swipe.current?.stop(), [])
  const onWheel = (event: WheelEvent): void => {
    const { rowSwipeLeft, rowSwipeRight } = useStore.getState().prefs
    if (event.shiftKey || event.ctrlKey) return
    if (rowSwipeLeft === 'none' && rowSwipeRight === 'none') return
    const bound = (direction: 'left' | 'right'): ChatGesture => {
      const { prefs } = useStore.getState()
      return direction === 'left' ? prefs.rowSwipeLeft : prefs.rowSwipeRight
    }
    swipe.current ??= createSwipe(
      (offset) => showSwipe(offset, bound),
      (direction) => latestGesture.current(bound(direction)),
    )
    swipe.current.wheel(event.deltaX, event.deltaY)
  }
  const middle = (event: MouseEvent): boolean =>
    event.button === 1 && useStore.getState().prefs.rowMiddleClick !== 'none'

  return (
    <div
      {...fingers.props}
      className={`row-wrap ${compact ? 'compact' : ''} ${dropping ? 'dropping' : ''}`}
      onContextMenu={onContext}
      onWheel={onWheel}
      onMouseDown={(event) => {
        if (middle(event)) event.preventDefault() // no scrolling with the mouse
      }}
      onAuxClick={(event) => {
        if (middle(event)) gesture(useStore.getState().prefs.rowMiddleClick)
      }}
      onDragOver={(event) => {
        if (!hasFiles(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
        setDropping(true)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false)
      }}
      onDrop={(event) => {
        if (!hasFiles(event)) return
        event.preventDefault()
        setDropping(false)
        useStore.getState().dropFiles(c.key, [...event.dataTransfer.files])
      }}
    >
      {fingers.buttons}
      {swiped && <SwipeHint c={c} direction={side} action={swiped} />}
      <button
        className={`row ${active ? 'active' : ''} ${cursor ? 'cursor' : ''} ${c.unread > 0 ? 'unread' : ''} ${selected ? 'selected' : ''}`}
        data-key={c.key}
        tabIndex={tabbable ? 0 : -1}
        aria-current={active || undefined}
        aria-pressed={selected || undefined}
        // Half a click ahead: the messages are there when the button comes up.
        onPointerDown={(event) => {
          if (event.button === 0 && !event.shiftKey && !hasMod(event))
            useStore.getState().preloadTimeline(c.key)
        }}
        onClick={onClick}
        onDoubleClick={() => gesture(useStore.getState().prefs.rowDoubleClick)}
        onKeyDown={onKeyDown}
      >
        {selected ? (
          <span className="row-check" aria-hidden="true">
            <Check size={compact ? 16 : 20} />
          </span>
        ) : (
          <Avatar
            name={title}
            seed={c.contactId ?? c.key}
            url={c.avatarUrl}
            size={compact ? 28 : 40}
            networks={compact ? undefined : c.networks}
          />
        )}
        <span className="row-text">
          <span className="row-line">
            <span className="row-name truncate">
              <bdi>{displayName(title)}</bdi>
            </span>
            <AccountTags accountIds={c.accountIds} compact={compact} />
            {compact && (
              <span className="row-preview truncate">
                {draftText ? (
                  <>
                    <b className="row-draft">Draft:</b> {draftText}
                  </>
                ) : (
                  <>
                    {preview.sent && <SentMark state={preview.sent} />}
                    {preview.text}
                  </>
                )}
              </span>
            )}
            {compact && <LabelDots labels={labels} />}
            {compact && <Marks c={c} reminded={reminded} />}
            <span className="row-time">
              {jump > 0 ? (
                <span className="kbd" aria-hidden="true">
                  {formatShortcut(['mod', String(jump)])}
                </span>
              ) : (
                <>
                  {c.pinned && <Pin size={11} aria-label="Pinned" />}
                  {c.snoozedUntil !== null ? (
                    <>
                      <Clock size={11} aria-hidden="true" /> {formatWake(c.snoozedUntil, now)}
                    </>
                  ) : (
                    formatRelative(c.lastActivityAt, now)
                  )}
                </>
              )}
            </span>
          </span>
          {!compact && (
            <span className="row-line">
              <span className={`row-preview truncate ${typing ? 'typing' : ''}`}>
                {draftText ? (
                  <>
                    <b className="row-draft">Draft:</b> {draftText}
                  </>
                ) : (
                  <>
                    {preview.sent && <SentMark state={preview.sent} />}
                    {PreviewIcon && (
                      <PreviewIcon size={12} className="row-kind" aria-hidden="true" />
                    )}
                    {preview.text}
                  </>
                )}
              </span>
              <LabelDots labels={labels} />
              <Marks c={c} reminded={reminded} />
            </span>
          )}
        </span>
      </button>
      <div className="row-tools">
        <RowButtons c={c} />
        <button
          className="icon-btn small"
          aria-label={`Actions for ${title}`}
          title="More"
          aria-haspopup="menu"
          tabIndex={-1}
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect()
            openMenuAt(box.right - 4, box.bottom + 4)
          }}
        >
          <MoreHorizontal size={16} />
        </button>
      </div>
    </div>
  )
})

/** The buttons you chose for a chat in the list. The shortcuts do the same, so Tab skips them. */
function RowButtons({ c }: { c: Conversation }) {
  const chosen = useStore((s) => s.prefs.rowActions)
  const hotkeys = useStore((s) => s.prefs.hotkeys)
  return known(chosen, CHAT_ACTIONS)
    .filter((action) => action !== 'window' || hasOwnWindow())
    .slice(0, MAX_ROW_ACTIONS)
    .map((action) => {
      const { label, icon: Icon, hotkey } = chatActionLook(c, action)
      const keys = hotkey ? showCombo(keysOf(hotkey, hotkeys)) : ''
      return (
        <button
          key={action}
          className="icon-btn small"
          aria-label={label}
          title={keys ? `${label} (${keys})` : label}
          tabIndex={-1}
          onClick={() => runChatAction(c, action)}
        >
          <Icon size={15} />
        </button>
      )
    })
}

/** The buttons that a finger swipes into view: the chosen action first, then what goes well with it. */
function swipeSides(c: Conversation, more: () => void): SwipeSides | null {
  const { prefs, selected } = useStore.getState()
  if (selected.length > 0) return null
  const button = (action: Exclude<ChatGesture, 'none'>): SwipeAction => ({
    id: action,
    label: chatActionWord(c, action),
    icon: chatActionLook(c, action).icon,
    run: () => runChatAction(c, action),
    leaves: action === 'archive',
  })
  const side = (direction: Direction): SwipeAction[] => {
    const first = touchGesture(direction, prefs)
    if (first === 'none') return []
    if (direction === 'left')
      return [button(first), { id: 'more', label: 'More', icon: MoreHorizontal, run: more }]
    return [button(first), button(first === 'pin' ? 'read' : 'pin')]
  }
  return { left: side('left'), right: side('right') }
}

/** What lets go of a swipe on a trackpad will do, in the space the row leaves. */
function SwipeHint(props: {
  c: Conversation
  direction: 'left' | 'right'
  action: Exclude<ChatGesture, 'none'>
}) {
  const { icon: Icon, label } = chatActionLook(props.c, props.action)
  return (
    <span className={`swipe-hint ${props.direction}`} aria-hidden="true">
      <Icon size={17} />
      <span>{label}</span>
    </span>
  )
}

/** Labels as small coloured dots, so every row keeps the same height. The names are in the tooltip. */
function LabelDots({ labels }: { labels: Label[] }) {
  if (labels.length === 0) return null
  return (
    <span className="row-dots" title={labels.map((l) => l.name).join(', ')}>
      {labels.slice(0, 3).map((l) => (
        <span key={l.id} className="label-dot" style={{ background: l.color }} />
      ))}
      <span className="sr-only">Labels: {labels.map((l) => l.name).join(', ')}</span>
    </span>
  )
}

/** Small signs after the preview: muted, reminder, mention and the unread count. */
function Marks({ c, reminded }: { c: Conversation; reminded: boolean }) {
  return (
    <>
      {reminded && <Clock size={12} className="row-muted" aria-label="Reminder set" />}
      {c.muted && <BellOff size={13} className="row-muted" aria-label="Muted" />}
      {c.mentions > 0 && (
        <span className="count" aria-label={`${c.mentions} mentions`}>
          @
        </span>
      )}
      {c.unread > 0 && (
        <span className={`count ${c.muted ? 'quiet' : ''}`} aria-label={`${c.unread} unread`}>
          {c.unread > 99 ? '99+' : c.unread}
        </span>
      )}
    </>
  )
}

function Health() {
  const elsewhere = useOtherComputer()
  const accounts = useStore((s) => s.accounts)
  const networks = useStore((s) => s.networks)
  const streamOpen = useStore((s) => s.streamOpen)
  const hosted = useStore((s) => s.health?.always_on)
  const loaded = useStore((s) => s.loaded)
  const copied = useStore((s) => s.copied !== null)
  const online = useOnline()
  const now = useNow()
  if (!loaded) return null
  const lines = healthLines(Object.values(accounts), networks, now)
  const { reconnectAccount, showToast, signIn: signInTo } = useStore.getState()

  return (
    <div className="inbox-health" role="status">
      {!online && (
        <span>
          <span className="status-dot warn" /> You are offline. Messages wait until you are back.
        </span>
      )}
      {online && !streamOpen && (
        <span>
          <span className="status-dot syncing" />{' '}
          {copied
            ? 'Connecting…'
            : hosted
              ? 'Your always-on Atrium cannot be reached. Trying again…'
              : elsewhere
                ? 'Your computer cannot be reached. Trying again…'
                : 'Reconnecting…'}
        </span>
      )}
      {lines.map((line) => {
        const account = accounts[line.accountId]
        const state = account?.state
        const signIn = state === 'bad_credentials' || state === 'logged_out'
        return (
          <span key={line.accountId} title={td(account?.state_message ?? '')}>
            <span className={`status-dot ${line.level}`} />
            <span className={line.reason ? undefined : 'truncate'}>{line.text}</span>
            {line.place && (
              <button className="link-btn" onClick={() => void showPlace(line.place!)}>
                Show these chats
              </button>
            )}
            {line.reconnect && (
              <button
                className="link-btn"
                onClick={() =>
                  signIn
                    ? account && signInTo(account.network)
                    : void reconnectAccount(line.accountId).catch(() =>
                        showToast('Could not reconnect', { tone: 'error' }),
                      )
                }
              >
                {signIn ? 'Sign in' : 'Reconnect'}
              </button>
            )}
          </span>
        )
      })}
    </div>
  )
}
