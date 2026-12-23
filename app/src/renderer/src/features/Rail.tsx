import {
  Archive,
  AudioLines,
  CalendarCheck,
  ChartNoAxesColumn,
  CircleDashed,
  Eye,
  EyeOff,
  Images,
  Inbox,
  Mail,
  Megaphone,
  Moon,
  Plus,
  Settings,
  Sparkles,
  SquarePen,
  Sun,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { getClient } from '@/api/session'
import type { Account } from '@/api/types'
import { Logo } from '@/components/Logo'
import { NetworkBadge } from '@/components/NetworkBadge'
import { usePhone } from '@/hooks/useNarrow'
import { useNow } from '@/hooks/useNow'
import { useStatusGroups } from '@/hooks/useStatusGroups'
import { accountLabel, accountMark } from '@/lib/accounts'
import { isMuted, isSnoozed } from '@/lib/chats'
import { accountLevel, accountStatusText } from '@/lib/health'
import { useHands } from '@/lib/handsfree'
import { keysOf, showCombo } from '@/lib/hotkeys'
import { networkInfo } from '@/lib/networks'
import { isStatusChat } from '@/lib/status'
import { resolveTheme } from '@/lib/theme'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { useAiReady } from './chatActions'
import { LabelIcon } from './labelIcon'
import { ContextMenu } from './RowMenu'

interface Tip {
  text: string
  top: number
}

interface RailNetwork {
  id: string
  /** Set when the network has several accounts and this button is for one of them. */
  account: string | null
  /** The account behind this button, also when it is the only one of its network. */
  accountId: string
  name: string
  /** The first letter of the account, to tell its button apart. */
  mark: string
  /** The colour of the account, the same as everywhere else it is shown. */
  color?: string
  /** The user's own profile photo on this account. */
  photo?: string
  problem: string | null
}

function initialOf(label: string): string {
  const letter = [...label.replace(/^[^\p{L}\p{N}]+/u, '')][0] ?? ''
  return letter.toLocaleUpperCase()
}

/** Which of several accounts a button is for: its photo, or its letter without one. */
function AccountBadge({ mark, color, photo }: { mark: string; color?: string; photo?: string }) {
  const [failed, setFailed] = useState<string | null>(null)
  if (photo && photo !== failed)
    return (
      <span className="rail-account photo" aria-hidden="true">
        <img
          src={getClient().mediaUrl(photo, 14)}
          alt=""
          draggable={false}
          decoding="async"
          onError={() => setFailed(photo)}
        />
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
      onClick={() => useStore.getState().openMail()}
    >
      <Mail size={18} />
    </RailButton>
  )
}

export function Rail() {
  const accounts = useStore((s) => s.accounts)
  const networks = useStore((s) => s.networks)
  const labels = useStore((s) => s.labels)
  const chats = useStore((s) => s.chats)
  const networkFilter = useStore((s) => s.networkFilter)
  const accountFilter = useStore((s) => s.accountFilter)
  const labelFilter = useStore((s) => s.labelFilter)
  const view = useStore((s) => s.view)
  const hotkeys = useStore((s) => s.prefs.hotkeys)
  const photos = useStore((s) => s.prefs.accountPhotos)
  const hiddenAccounts = useStore((s) => s.prefs.hiddenAccounts)
  const channelsInInbox = useStore((s) => s.prefs.channelsInInbox)
  const tab = useStore((s) => s.tab)
  const dark = useStore((s) => resolveTheme(s.prefs.theme) === 'dark')
  const {
    setTab,
    setNetworkFilter,
    setLabelFilter,
    toggleTheme,
    openSettings,
    setView,
    openDialog,
  } = useStore.getState()
  const talking = useHands((h) => h.on)
  const ai = useAiReady()
  const now = useNow()
  const phone = usePhone()
  const [menu, setMenu] = useState<{ item: RailNetwork; x: number; y: number } | null>(null)
  const [channelMenu, setChannelMenu] = useState<{ x: number; y: number } | null>(null)
  const [tip, setTip] = useState<Tip | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ top: false, bottom: false })

  const measure = useCallback(() => {
    const el = scroller.current
    if (!el) return
    // On a phone the rail lies along the bottom and scrolls sideways.
    const top = el.scrollTop > 2 || el.scrollLeft > 2
    const bottom =
      el.scrollHeight - el.clientHeight - el.scrollTop > 2 ||
      el.scrollWidth - el.clientWidth - el.scrollLeft > 2
    setEdges((e) => (e.top === top && e.bottom === bottom ? e : { top, bottom }))
  }, [])

  // One button per network; a network with several accounts gets one per account, so each can be
  // read on its own.
  const networkList = useMemo(() => {
    const byNetwork = new Map<string, Account[]>()
    for (const account of Object.values(accounts)) {
      const list = byNetwork.get(account.network)
      if (list) list.push(account)
      else byNetwork.set(account.network, [account])
    }
    const out: RailNetwork[] = []
    for (const [id, list] of byNetwork) {
      const name = networkInfo(networks, id).name
      const problemOf = (account: Account): string | null =>
        accountLevel(account) === 'warn' ? accountStatusText(account, name, now) : null
      if (list.length === 1) {
        const only = list[0] as Account
        out.push({
          id,
          account: null,
          accountId: only.id,
          name,
          mark: '',
          problem: problemOf(only),
        })
        continue
      }
      list.sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0) || a.id.localeCompare(b.id))
      for (const account of list) {
        const label = accountLabel(account)
        out.push({
          id,
          account: account.id,
          accountId: account.id,
          name: label ? `${name} · ${label}` : name,
          mark: initialOf(label),
          color: accountMark(accounts, account.id)?.color,
          photo: account.avatar_url,
          problem: problemOf(account),
        })
      }
    }
    return out
  }, [accounts, networks, now])

  const labelList = useMemo(
    () =>
      Object.values(labels).sort((a, b) => a.position - b.position || a.name.localeCompare(b.name)),
    [labels],
  )

  const unread = useMemo(() => {
    const byNetwork = new Map<string, number>()
    const byAccount = new Map<string, number>()
    const byLabel = new Map<string, number>()
    let total = 0
    let channels = 0
    for (const chat of Object.values(chats)) {
      if (chat.unread_count === 0 || chat.archived || isMuted(chat, now) || isSnoozed(chat, now))
        continue
      if (chat.request || chat.low_priority || isStatusChat(chat)) continue
      if (chat.kind === 'channel' && !channelsInInbox) {
        channels += 1
        continue
      }
      if (!hiddenAccounts.includes(chat.account_id)) total += 1
      byNetwork.set(chat.network, (byNetwork.get(chat.network) ?? 0) + 1)
      byAccount.set(chat.account_id, (byAccount.get(chat.account_id) ?? 0) + 1)
      for (const id of chat.labels) byLabel.set(id, (byLabel.get(id) ?? 0) + 1)
    }
    return { total, channels, byNetwork, byAccount, byLabel }
  }, [chats, hiddenAccounts, channelsInInbox, now])

  const hasStatus = useMemo(() => Object.values(chats).some(isStatusChat), [chats])

  const hasChannels = useMemo(
    () => !channelsInInbox && Object.values(chats).some((c) => c.kind === 'channel'),
    [chats, channelsInInbox],
  )

  useEffect(measure, [measure, phone, networkList.length, labelList.length])
  useEffect(() => {
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [measure])

  const inbox = view === 'inbox'
  // These two are lists of their own, whatever network was open before.
  const place = inbox && !networkFilter && !labelFilter ? tab : null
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
      {!phone && (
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
      )}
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
        <RailButton
          label="Today"
          pressed={view === 'today'}
          onClick={() => setView(view === 'today' ? 'inbox' : 'today')}
          onTip={setTip}
        >
          <CalendarCheck size={18} />
        </RailButton>
        {!isWebVersion && <MailButton pressed={view === 'mail'} onTip={setTip} />}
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
        <RailButton
          label="Archived"
          pressed={place === 'archived'}
          onClick={() => showPlace('archived')}
          onTip={setTip}
        >
          <Archive size={18} />
        </RailButton>
        <RailButton
          label="Files"
          tip="Photos, files and links of all chats"
          pressed={view === 'files'}
          onClick={() => setView(view === 'files' ? 'inbox' : 'files')}
          onTip={setTip}
        >
          <Images size={18} />
        </RailButton>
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
        {!isWebVersion && (
          <RailButton
            label="Hands-free"
            tip={`Hands-free  ${showCombo(keysOf('handsfree', hotkeys))}`}
            pressed={talking}
            onClick={() => useHands.getState().toggle()}
            onTip={setTip}
          >
            <AudioLines size={18} />
          </RailButton>
        )}
        {ai && (
          <RailButton
            label="Ask your messages"
            pressed={view === 'ask'}
            onClick={() =>
              useStore.setState({ view: view === 'ask' ? 'inbox' : 'ask', askIn: null })
            }
            onTip={setTip}
          >
            <Sparkles size={18} />
          </RailButton>
        )}
        <RailButton
          label="Numbers"
          pressed={view === 'stats'}
          onClick={() => setView(view === 'stats' ? 'inbox' : 'stats')}
          onTip={setTip}
        >
          <ChartNoAxesColumn size={18} />
        </RailButton>
        <RailButton
          label="Add account"
          pressed={view === 'add-account' || view === 'move-accounts'}
          onClick={() => setView('add-account')}
          onTip={setTip}
        >
          <Plus size={18} />
        </RailButton>
        {!phone && (
          <RailButton
            label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            onClick={toggleTheme}
            onTip={setTip}
          >
            {dark ? <Sun size={18} /> : <Moon size={18} />}
          </RailButton>
        )}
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
      {tip && !phone && (
        <span className="rail-tip" role="tooltip" style={{ top: tip.top }}>
          {tip.text}
        </span>
      )}
    </nav>
  )
}
