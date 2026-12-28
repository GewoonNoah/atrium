import {
  Archive,
  AudioLines,
  CalendarCheck,
  CalendarDays,
  ChartNoAxesColumn,
  Check,
  CircleDashed,
  Ellipsis,
  Eye,
  EyeOff,
  Images,
  Inbox,
  Lock,
  Mail,
  Megaphone,
  Moon,
  Phone,
  Plus,
  Settings,
  Sparkles,
  SquarePen,
  Sun,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { usePhoto } from '@/components/Avatar'
import { Logo } from '@/components/Logo'
import { NetworkBadge } from '@/components/NetworkBadge'
import { Popover } from '@/components/Popover'
import { usePhone } from '@/hooks/useNarrow'
import { useRail, type RailNetwork } from '@/hooks/useRail'
import { useStatusGroups } from '@/hooks/useStatusGroups'
import { ALL_INBOXES } from '@/lib/mail'
import { lockNow, useLock } from '@/lib/appLock'
import { useHands } from '@/lib/handsfree'
import { keysOf, showCombo } from '@/lib/hotkeys'
import { resolveTheme } from '@/lib/theme'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { useAiReady } from './chatActions'
import { LabelIcon } from './labelIcon'
import { PhoneBar } from './PhoneBar'
import { ContextMenu } from './RowMenu'

interface Tip {
  text: string
  top: number
}

/** Which of several accounts a button is for: its photo, or its letter without one. */
export function AccountBadge({
  mark,
  color,
  photo,
}: {
  mark: string
  color?: string
  photo?: string
}) {
  const { src, onError } = usePhoto(photo, 14)
  if (src)
    return (
      <span className="rail-account photo" aria-hidden="true">
        <img src={src} alt="" draggable={false} decoding="async" onError={onError} />
      </span>
    )
  if (!mark) return null
  return (
    <span className="rail-account" style={{ background: color }} aria-hidden="true">
      {mark}
    </span>
  )
}

interface ButtonProps {
  label: string
  /** Longer text for the tooltip; the label stays the accessible name. */
  tip?: string
  pressed?: boolean
  unread?: number
  warn?: boolean
  /** Its chats are kept out of All chats. */
  hidden?: boolean
  /** It opens a menu. */
  menu?: { 'aria-expanded': boolean; 'aria-haspopup': 'dialog' | undefined }
  onMenu?: (x: number, y: number) => void
  onClick: () => void
  onTip: (tip: Tip | null) => void
  children: ReactNode
}

function RailButton({
  label,
  tip,
  pressed,
  unread = 0,
  warn,
  hidden,
  menu,
  onMenu,
  onClick,
  onTip,
  children,
}: ButtonProps) {
  const show = (el: HTMLElement): void => {
    const box = el.getBoundingClientRect()
    onTip({ text: tip ?? label, top: box.top + box.height / 2 })
  }
  return (
    <button
      className={`rail-btn ${hidden ? 'hidden-inbox' : ''}`}
      aria-label={[
        label,
        unread > 0 && `${unread} unread`,
        warn && 'needs attention',
        hidden && 'not in All chats',
      ]
        .filter(Boolean)
        .join(', ')}
      aria-pressed={pressed}
      {...menu}
      onClick={() => {
        onTip(null)
        onClick()
      }}
      onContextMenu={(e) => {
        if (!onMenu) return
        e.preventDefault()
        onTip(null)
        onMenu(e.clientX, e.clientY)
      }}
      onKeyDown={(e) => {
        if (!onMenu || (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey))) return
        e.preventDefault()
        onTip(null)
        const box = e.currentTarget.getBoundingClientRect()
        onMenu(box.right, box.top)
      }}
      onPointerEnter={(e) => show(e.currentTarget)}
      onPointerLeave={() => onTip(null)}
      onFocus={(e) => e.currentTarget.matches(':focus-visible') && show(e.currentTarget)}
      onBlur={() => onTip(null)}
    >
      {children}
      {unread > 0 && <span className="rail-dot" aria-hidden="true" />}
      {warn && <span className="rail-warn" aria-hidden="true" />}
    </button>
  )
}

/** On its own, so a new update renders this button and not the whole rail. */
function StatusButton(props: Pick<ButtonProps, 'pressed' | 'onClick' | 'onTip'>) {
  const fresh = useStatusGroups().filter((g) => g.firstNew >= 0).length
  return (
    <RailButton {...props} label="Status" unread={fresh}>
      <CircleDashed size={18} />
    </RailButton>
  )
}

/** On its own, so new mail renders this button and not the whole rail. */
function MailButton(props: Pick<ButtonProps, 'pressed' | 'onTip'>) {
  const unread = useStore((s) => s.mail.boxes.reduce((n, b) => n + b.unread, 0))
  const warn = useStore((s) => s.mail.boxes.some((b) => b.state === 'needs_password'))
  const hotkeys = useStore((s) => s.prefs.hotkeys)
  return (
    <RailButton
      {...props}
      label="Mail"
      tip={`Mail  ${showCombo(keysOf('mail', hotkeys))}`}
      unread={unread}
      warn={warn}
      onClick={() => useStore.getState().openMail(ALL_INBOXES)}
    >
      <Mail size={18} />
    </RailButton>
  )
}

function CalendarButton(props: Pick<ButtonProps, 'pressed' | 'onClick' | 'onTip'>) {
  const warn = useCalendar((s) => !!s.overview?.accounts.some((a) => a.state === 'needs_sign_in'))
  const hotkeys = useStore((s) => s.prefs.hotkeys)
  return (
    <RailButton
      {...props}
      label="Calendar"
      tip={`Calendar  ${showCombo(keysOf('calendar', hotkeys))}`}
      warn={warn}
    >
      <CalendarDays size={18} />
    </RailButton>
  )
}

/** What you need now and then, so the side bar is about your chats. */
function MoreButton(props: {
  archived: boolean
  communities: boolean
  onArchived: () => void
  onTip: (tip: Tip | null) => void
}) {
  const { archived, communities: hasCommunities, onArchived, onTip } = props
  const view = useStore((s) => s.view)
  const hotkeys = useStore((s) => s.prefs.hotkeys)
  const dark = useStore((s) => resolveTheme(s.prefs.theme) === 'dark')
  const talking = useHands((h) => h.on)
  const canLock = useLock((s) => s.on)
  const { setView, toggleTheme } = useStore.getState()
  const ai = useAiReady()
  const numbers = view === 'stats'
  const files = view === 'files'
  const calls = view === 'calls'
  const communities = view === 'communities'
  const asking = view === 'ask'
  const adding = view === 'add-account' || view === 'move-accounts'
  return (
    <Popover
      label="More"
      side="top"
      align="start"
      className="rail-menu"
      trigger={({ onClick, ...menu }) => (
        <RailButton
          label="More"
          pressed={archived || files || calls || communities || asking || numbers || adding}
          menu={menu}
          onClick={onClick}
          onTip={onTip}
        >
          <Ellipsis size={18} />
        </RailButton>
      )}
    >
      {(close) => {
        const item = (
          label: string,
          Icon: LucideIcon,
          run: () => void,
          on?: boolean,
          keys = '',
        ) => (
          <button
            type="button"
            className="menu-item"
            aria-current={on || undefined}
            onClick={() => {
              close()
              run()
            }}
          >
            <Icon size={15} aria-hidden="true" />
            <span>{label}</span>
            {on ? (
              <Check size={14} className="menu-check" aria-hidden="true" />
            ) : (
              keys && <span className="hint keys">{keys}</span>
            )}
          </button>
        )
        return (
          <>
            {item('Archived', Archive, onArchived, archived)}
            {item('Calls', Phone, () => setView(calls ? 'inbox' : 'calls'), calls)}
            {hasCommunities &&
              item(
                'Communities',
                Users,
                () => setView(communities ? 'inbox' : 'communities'),
                communities,
              )}
            {item('Files', Images, () => setView(files ? 'inbox' : 'files'), files)}
            {ai &&
              item(
                'Ask your messages',
                Sparkles,
                () => useStore.setState({ view: asking ? 'inbox' : 'ask', askIn: null }),
                asking,
              )}
            {item(
              'Numbers',
              ChartNoAxesColumn,
              () => setView(numbers ? 'inbox' : 'stats'),
              numbers,
            )}
            {!isWebVersion &&
              item(
                'Hands-free',
                AudioLines,
                () => useHands.getState().toggle(),
                talking,
                showCombo(keysOf('handsfree', hotkeys)),
              )}
            <div className="menu-sep" role="separator" />
            {item('Add account', Plus, () => setView('add-account'), adding)}
            {item(
              dark ? 'Switch to light mode' : 'Switch to dark mode',
              dark ? Sun : Moon,
              toggleTheme,
              false,
              showCombo(keysOf('theme', hotkeys)),
            )}
            {canLock &&
              item('Lock', Lock, () => void lockNow(), false, showCombo(keysOf('lock', hotkeys)))}
          </>
        )
      }}
    </Popover>
  )
}

/** The networks, labels and pages: beside the chats, or as a bar with names under them on a phone. */
export function Rail() {
  return usePhone() ? <PhoneBar /> : <SideRail />
}

function SideRail() {
  const { networkList, labelList, unread, hasStatus, hasChannels, hasCommunities } = useRail()
  const networkFilter = useStore((s) => s.networkFilter)
  const accountFilter = useStore((s) => s.accountFilter)
  const labelFilter = useStore((s) => s.labelFilter)
  const communityFilter = useStore((s) => s.communityFilter)
  const view = useStore((s) => s.view)
  const hotkeys = useStore((s) => s.prefs.hotkeys)
  const photos = useStore((s) => s.prefs.accountPhotos)
  const hiddenAccounts = useStore((s) => s.prefs.hiddenAccounts)
  const tab = useStore((s) => s.tab)
  const { setTab, setNetworkFilter, setLabelFilter, openSettings, setView, openDialog } =
    useStore.getState()
  const [menu, setMenu] = useState<{ item: RailNetwork; x: number; y: number } | null>(null)
  const [channelMenu, setChannelMenu] = useState<{ x: number; y: number } | null>(null)
  const [tip, setTip] = useState<Tip | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ top: false, bottom: false })

  const measure = useCallback(() => {
    const el = scroller.current
    if (!el) return
    const top = el.scrollTop > 2
    const bottom = el.scrollHeight - el.clientHeight - el.scrollTop > 2
    setEdges((e) => (e.top === top && e.bottom === bottom ? e : { top, bottom }))
  }, [])

  useEffect(measure, [measure, networkList.length, labelList.length])
  useEffect(() => {
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [measure])

  const inbox = view === 'inbox'
  // These two are lists of their own, whatever network was open before.
  const place = inbox && !networkFilter && !labelFilter && !communityFilter ? tab : null
  const apart = place === 'channels' || place === 'archived'
  const everything = place !== null && !apart
  const showPlace = (to: 'channels' | 'archived'): void => {
    const open = place === to
    setNetworkFilter(null)
    setLabelFilter(null)
    setTab(open ? 'all' : to)
  }
  const showAll = (): void => {
    if (tab === 'channels' || tab === 'archived') setTab('all')
    setNetworkFilter(null)
    setLabelFilter(null)
  }

  return (
    <nav className="rail" aria-label="Networks and labels">
      <span className="rail-logo">
        <Logo />
      </span>
      <RailButton
        label="New chat"
        tip={`New chat  ${showCombo(keysOf('newChat', hotkeys))}`}
        onClick={() => openDialog({ type: 'new-chat' })}
        onTip={setTip}
      >
        <span className="rail-new">
          <SquarePen size={16} />
        </span>
      </RailButton>
      <div
        ref={scroller}
        className={`rail-scroll scroll ${edges.top ? 'fade-top' : ''} ${edges.bottom ? 'fade-bottom' : ''}`}
        onScroll={measure}
      >
        <RailButton
          label="All chats"
          pressed={everything}
          unread={unread.total}
          onClick={showAll}
          onTip={setTip}
        >
          <Inbox size={18} />
        </RailButton>
        <MailButton pressed={view === 'mail'} onTip={setTip} />
        <RailButton
          label="Today"
          pressed={view === 'today'}
          onClick={() => setView(view === 'today' ? 'inbox' : 'today')}
          onTip={setTip}
        >
          <CalendarCheck size={18} />
        </RailButton>
        <CalendarButton
          pressed={view === 'calendar'}
          onClick={() => setView(view === 'calendar' ? 'inbox' : 'calendar')}
          onTip={setTip}
        />
        {hasStatus && (
          <StatusButton
            pressed={view === 'status'}
            onClick={() => setView(view === 'status' ? 'inbox' : 'status')}
            onTip={setTip}
          />
        )}
        {hasChannels && (
          <RailButton
            label="Channels"
            pressed={place === 'channels'}
            unread={unread.channels}
            onMenu={(x, y) => setChannelMenu({ x, y })}
            onClick={() => showPlace('channels')}
            onTip={setTip}
          >
            <Megaphone size={18} />
          </RailButton>
        )}
        {networkList.length > 0 && <div className="rail-sep" role="separator" />}
        {networkList.map((item) => {
          const { id, account, accountId, name, mark, color, photo, problem } = item
          const hidden = hiddenAccounts.includes(accountId)
          const pressed = inbox && networkFilter === id && accountFilter === account
          return (
            <RailButton
              key={account ?? id}
              label={name}
              tip={problem ?? (hidden ? `${name} (not in All chats)` : name)}
              hidden={hidden}
              onMenu={(x, y) => setMenu({ item, x, y })}
              pressed={pressed}
              unread={account ? unread.byAccount.get(account) : unread.byNetwork.get(id)}
              warn={!!problem}
              onClick={() => (pressed ? setNetworkFilter(null) : setNetworkFilter(id, account))}
              onTip={setTip}
            >
              <NetworkBadge id={id} size={24} />
              <AccountBadge mark={mark} color={color} photo={photos ? photo : undefined} />
            </RailButton>
          )
        })}
        {labelList.length > 0 && <div className="rail-sep" role="separator" />}
        {labelList.map((label) => (
          <RailButton
            key={label.id}
            label={`Label ${label.name}`}
            tip={label.name}
            pressed={inbox && labelFilter === label.id}
            unread={unread.byLabel.get(label.id)}
            onClick={() => setLabelFilter(labelFilter === label.id && inbox ? null : label.id)}
            onTip={setTip}
          >
            <LabelIcon label={label} size={18} />
          </RailButton>
        ))}
      </div>
      <div className="rail-foot">
        <MoreButton
          archived={place === 'archived'}
          communities={hasCommunities}
          onArchived={() => showPlace('archived')}
          onTip={setTip}
        />
        <RailButton
          label="Settings"
          tip={`Settings  ${showCombo(keysOf('settings', hotkeys))}`}
          pressed={view === 'settings'}
          onClick={() => openSettings()}
          onTip={setTip}
        >
          <Settings size={18} />
        </RailButton>
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={`Actions for ${menu.item.name}`}
          onClose={() => setMenu(null)}
        >
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              setMenu(null)
              useStore.getState().toggleAccountHidden(menu.item.accountId)
            }}
          >
            {hiddenAccounts.includes(menu.item.accountId) ? (
              <>
                <Eye size={15} aria-hidden="true" /> <span>Show in All chats</span>
              </>
            ) : (
              <>
                <EyeOff size={15} aria-hidden="true" /> <span>Hide from All chats</span>
              </>
            )}
          </button>
        </ContextMenu>
      )}
      {channelMenu && (
        <ContextMenu
          x={channelMenu.x}
          y={channelMenu.y}
          label="Actions for channels"
          onClose={() => setChannelMenu(null)}
        >
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              setChannelMenu(null)
              if (tab === 'channels') setTab('all')
              useStore.getState().setPref('channelsInInbox', true)
            }}
          >
            <Eye size={15} aria-hidden="true" /> <span>Show in All chats</span>
          </button>
        </ContextMenu>
      )}
      {tip && (
        <span className="rail-tip" role="tooltip" style={{ top: tip.top }}>
          {tip.text}
        </span>
      )}
    </nav>
  )
}
