import {
  AppWindow,
  AudioLines,
  CalendarDays,
  Check,
  CircleDashed,
  Columns2,
  Ellipsis,
  Eye,
  EyeOff,
  Inbox,
  Laptop,
  Lock,
  Mail,
  Moon,
  PanelLeftClose,
  Plus,
  Settings,
  SlidersHorizontal,
  Sparkles,
  SquarePen,
  Sun,
  type LucideIcon,
} from 'lucide-react'
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Logo } from '@/components/Logo'
import { NetworkBadge } from '@/components/NetworkBadge'
import { Popover } from '@/components/Popover'
import { usePhone } from '@/hooks/useNarrow'
import { PHONE_PAGES, useRailPages } from '@/hooks/usePhoneTabs'
import type { RailNetwork, useRail } from '@/hooks/useRail'
import { useStatusGroups } from '@/hooks/useStatusGroups'
import { ALL_INBOXES } from '@/lib/mail'
import { lockNow, useLock } from '@/lib/appLock'
import { useHands } from '@/lib/handsfree'
import { keysOf, showCombo, type HotkeyId } from '@/lib/hotkeys'
import { isExtra, isPane } from '@/lib/page'
import { RAIL_PAGES, type RailPage } from '@/lib/railPages'
import { placeNow, splitHost } from '@/lib/split'
import { resolveTheme } from '@/lib/theme'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import {
  canSplit,
  hasPageWindow,
  openBeside,
  openInWindow,
  openOther,
  useAiReady,
} from './chatActions'
import { AccountBadge, AccountIcon } from './AccountIcon'
import { LabelIcon } from './labelIcon'
import { BOTH_LABEL, toggleBoth, useBoth } from './sync/both'
import { asideName } from './sync/elsewhere'
import { PhoneBar } from './PhoneBar'
import { placeLabel } from './placeTitle'
import { ContextMenu } from './RowMenu'

interface Tip {
  text: string
  top: number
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
      {unread > 0 && (
        <span className="rail-count" aria-hidden="true">
          {unread > 99 ? '99+' : unread}
        </span>
      )}
      {warn && <span className="rail-warn" aria-hidden="true" />}
    </button>
  )
}

type PageProps = Pick<ButtonProps, 'pressed' | 'onClick' | 'onTip' | 'onMenu'>

/** On its own, so a new update renders this button and not the whole rail. */
function StatusButton(props: PageProps) {
  const fresh = useStatusGroups().filter((g) => g.firstNew >= 0).length
  return (
    <RailButton {...props} label="Status" unread={fresh}>
      <CircleDashed size={18} />
    </RailButton>
  )
}

/** The keys that open a page. */
const PAGE_KEYS: Partial<Record<RailPage, HotkeyId>> = {
  chats: 'chats',
  mail: 'mail',
  today: 'today',
  calendar: 'calendar',
  archived: 'showArchived',
  calls: 'calls',
  communities: 'communities',
  files: 'allFiles',
  stats: 'stats',
}

const pageKeys = (id: RailPage, hotkeys: Record<string, string>): string => {
  const key = PAGE_KEYS[id]
  return key ? showCombo(keysOf(key, hotkeys)) : ''
}

/** On its own, so new mail renders this button and not the whole rail. */
function MailButton(props: PageProps) {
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
    >
      <Mail size={18} />
    </RailButton>
  )
}

function CalendarButton(props: PageProps) {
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

type Unread = ReturnType<typeof useRail>['unread']

const unreadOf = ({ id, account }: RailNetwork, unread: Unread): number | undefined =>
  account ? unread.byAccount.get(account) : unread.byNetwork.get(id)

/** What you need now and then, so the side bar is about your chats. */
function MoreButton(props: {
  /** The pages that are not in the side bar. */
  pages: readonly RailPage[]
  current: RailPage | null
  onPage: (page: RailPage) => void
  /** The networks that are not in the side bar. */
  networks: readonly RailNetwork[]
  unread: Unread
  isOpen: (network: RailNetwork) => boolean
  onNetwork: (network: RailNetwork) => void
  onTip: (tip: Tip | null) => void
}) {
  const { pages, current, onPage, networks, unread, isOpen, onNetwork, onTip } = props
  const view = useStore((s) => s.view)
  const hotkeys = useStore((s) => s.prefs.hotkeys)
  const dark = useStore((s) => resolveTheme(s.prefs.theme) === 'dark')
  const talking = useHands((h) => h.on)
  const canLock = useLock((s) => s.on)
  const hiddenAccounts = useStore((s) => s.prefs.hiddenAccounts)
  const { setView, toggleTheme } = useStore.getState()
  const ai = useAiReady()
  const both = useBoth()
  const handsFree = !isWebVersion && (isPane || !isExtra)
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
          pressed={
            asking ||
            adding ||
            (current !== null && pages.includes(current)) ||
            networks.some(isOpen)
          }
          warn={networks.some((n) => n.problem)}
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
            {pages.map((id) => (
              <Fragment key={id}>
                {item(
                  PHONE_PAGES[id].label,
                  PHONE_PAGES[id].icon,
                  () => onPage(id),
                  id === current,
                  pageKeys(id, hotkeys),
                )}
              </Fragment>
            ))}
            {ai &&
              item(
                'Ask your messages',
                Sparkles,
                () => useStore.setState({ view: asking ? 'inbox' : 'ask', askIn: null }),
                asking,
                showCombo(keysOf('ask', hotkeys)),
              )}
            {handsFree &&
              item(
                'Hands-free',
                AudioLines,
                () => (isPane ? splitHost()?.handsfree() : useHands.getState().toggle()),
                talking,
                showCombo(keysOf('handsfree', hotkeys)),
              )}
            {networks.length > 0 && (
              <>
                {(pages.length > 0 || ai || handsFree) && (
                  <div className="menu-sep" role="separator" />
                )}
                {networks.map((n) => {
                  const on = isOpen(n)
                  const hint = n.problem ? 'needs attention' : unreadOf(n, unread)
                  return (
                    <button
                      key={n.accountId}
                      type="button"
                      className="menu-item"
                      aria-current={on || undefined}
                      onClick={() => {
                        close()
                        onNetwork(n)
                      }}
                    >
                      <AccountIcon
                        accountId={n.accountId}
                        hidden={hiddenAccounts.includes(n.accountId)}
                      />
                      <span>{n.aside ? asideName(n.name) : n.name}</span>
                      {on ? (
                        <Check size={14} className="menu-check" aria-hidden="true" />
                      ) : (
                        !!hint && <span className="hint">{hint}</span>
                      )}
                    </button>
                  )
                })}
              </>
            )}
            <div className="menu-sep" role="separator" />
            {canSplit() &&
              item('Split screen', Columns2, openOther, false, showCombo(keysOf('split', hotkeys)))}
            {hasPageWindow() &&
              item(
                'New window',
                AppWindow,
                () => openInWindow(placeNow(useStore.getState())),
                false,
                showCombo(keysOf('newWindow', hotkeys)),
              )}
            {both.can && item(BOTH_LABEL, Laptop, () => toggleBoth(both), both.on)}
            {(canSplit() || hasPageWindow() || both.can) && (
              <div className="menu-sep" role="separator" />
            )}
            {item('Add account', Plus, () => setView('add-account'), adding)}
            {item(
              dark ? 'Switch to light mode' : 'Switch to dark mode',
              dark ? Sun : Moon,
              toggleTheme,
              false,
              showCombo(keysOf('theme', hotkeys)),
            )}
            {item('Change this bar', SlidersHorizontal, () =>
              useStore.getState().openSettings('appearance', 'side-bar'),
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
  const { pages, networks, otherNetworks, empty, rail } = useRailPages()
  const { labelList, unread, hasChannels } = rail
  const networkFilter = useStore((s) => s.networkFilter)
  const accountFilter = useStore((s) => s.accountFilter)
  const labelFilter = useStore((s) => s.labelFilter)
  const communityFilter = useStore((s) => s.communityFilter)
  const view = useStore((s) => s.view)
  const hotkeys = useStore((s) => s.prefs.hotkeys)
  const newChat = useStore((s) => s.prefs.railNewChat)
  const photos = useStore((s) => s.prefs.accountPhotos)
  const hiddenAccounts = useStore((s) => s.prefs.hiddenAccounts)
  const tab = useStore((s) => s.tab)
  const { setTab, setNetworkFilter, setLabelFilter, openSettings, setView, openDialog } =
    useStore.getState()
  const [menu, setMenu] = useState<{ item: RailNetwork; x: number; y: number } | null>(null)
  const [channelMenu, setChannelMenu] = useState<{ x: number; y: number } | null>(null)
  const [pageMenu, setPageMenu] = useState<{ view: string; x: number; y: number } | null>(null)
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

  useEffect(measure, [measure, networks.length, labelList.length, pages.length])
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

  // With the channels between the other chats they have no list of their own.
  const shown = pages.filter((id) => id !== 'channels' || hasChannels)
  const others = RAIL_PAGES.filter((id) => !pages.includes(id) && (id === 'mail' || !empty.has(id)))
  const current: RailPage | null = everything
    ? 'chats'
    : apart
      ? place
      : (RAIL_PAGES.find((id) => id === view) ?? null)
  // A second click on a page goes back to the chats.
  const openPage = (id: RailPage): void => {
    if (id === 'chats') showAll()
    else if (id === 'channels' || id === 'archived') showPlace(id)
    else if (id === 'mail') useStore.getState().openMail(ALL_INBOXES)
    else setView(view === id ? 'inbox' : id)
  }
  const isOpen = (n: RailNetwork): boolean =>
    inbox && networkFilter === n.id && accountFilter === n.account
  const openNetwork = (n: RailNetwork): void =>
    isOpen(n) ? setNetworkFilter(null) : setNetworkFilter(n.id, n.account)
  const pageButton = (id: RailPage): ReactNode => {
    const view = id === 'chats' ? 'inbox' : id
    const props = {
      pressed: current === id,
      onClick: () => openPage(id),
      onTip: setTip,
      onMenu:
        canSplit() || hasPageWindow()
          ? (x: number, y: number) => setPageMenu({ view, x, y })
          : undefined,
    }
    if (id === 'mail') return <MailButton key={id} {...props} />
    if (id === 'calendar') return <CalendarButton key={id} {...props} />
    if (id === 'status') return <StatusButton key={id} {...props} />
    if (id === 'chats')
      return (
        <RailButton
          key={id}
          {...props}
          label="All chats"
          tip={`All chats  ${pageKeys(id, hotkeys)}`}
          unread={unread.total}
        >
          <Inbox size={18} />
        </RailButton>
      )
    const { icon: Icon, label } = PHONE_PAGES[id]
    const channels = id === 'channels'
    return (
      <RailButton
        key={id}
        {...props}
        label={label}
        tip={`${label}  ${pageKeys(id, hotkeys)}`.trim()}
        unread={channels ? unread.channels : 0}
        // The archive is a list between the chats, not a page.
        onMenu={
          channels
            ? (x, y) => setChannelMenu({ x, y })
            : id === 'archived'
              ? undefined
              : props.onMenu
        }
      >
        <Icon size={18} />
      </RailButton>
    )
  }

  return (
    <nav className="rail" aria-label="Networks and labels">
      <span className="rail-logo">
        <Logo />
      </span>
      {newChat && (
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
        {shown.map(pageButton)}
        {networks.length > 0 && <div className="rail-sep" role="separator" />}
        {networks.map((item, i) => {
          const { id, account, accountId, mark, color, photo, problem, aside } = item
          const name = aside ? asideName(item.name) : item.name
          const first = aside && i > 0 && !networks[i - 1]?.aside
          const hidden = hiddenAccounts.includes(accountId)
          return (
            <Fragment key={`${id} ${account}`}>
              {first && <div className="rail-sep" role="separator" />}
              <RailButton
                label={name}
                tip={problem ?? (hidden ? `${name} (not in All chats)` : name)}
                hidden={hidden}
                onMenu={(x, y) => setMenu({ item, x, y })}
                pressed={isOpen(item)}
                unread={unreadOf(item, unread)}
                warn={!!problem}
                onClick={() => openNetwork(item)}
                onTip={setTip}
              >
                <NetworkBadge id={id} size={24} />
                <AccountBadge mark={mark} color={color} photo={photos ? photo : undefined} />
              </RailButton>
            </Fragment>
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
          pages={others}
          current={current}
          onPage={openPage}
          networks={otherNetworks}
          unread={unread}
          isOpen={isOpen}
          onNetwork={openNetwork}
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
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              setMenu(null)
              useStore.getState().toggleRailHidden(menu.item.accountId)
            }}
          >
            <PanelLeftClose size={15} aria-hidden="true" /> <span>Move to More</span>
          </button>
        </ContextMenu>
      )}
      {pageMenu && (
        <ContextMenu
          x={pageMenu.x}
          y={pageMenu.y}
          label={`Actions for ${placeLabel(pageMenu.view)}`}
          onClose={() => setPageMenu(null)}
        >
          {canSplit() && (
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                setPageMenu(null)
                openBeside({ view: pageMenu.view })
              }}
            >
              <Columns2 size={15} aria-hidden="true" /> <span>Open beside</span>
            </button>
          )}
          {hasPageWindow() && (
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                setPageMenu(null)
                openInWindow({ view: pageMenu.view })
              }}
            >
              <AppWindow size={15} aria-hidden="true" /> <span>Open in own window</span>
            </button>
          )}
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
