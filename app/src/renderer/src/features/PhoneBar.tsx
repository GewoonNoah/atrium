import {
  Archive,
  AudioLines,
  CalendarCheck,
  ChartNoAxesColumn,
  CircleDashed,
  Ellipsis,
  Images,
  Mail,
  Megaphone,
  MessageCircle,
  Moon,
  Plus,
  Settings,
  Sparkles,
  Sun,
  type LucideIcon,
} from 'lucide-react'
import { Popover } from '@/components/Popover'
import { useRail } from '@/hooks/useRail'
import { useStatusGroups } from '@/hooks/useStatusGroups'
import { useHands } from '@/lib/handsfree'
import { resolveTheme } from '@/lib/theme'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { useAiReady } from './chatActions'

interface TabProps {
  icon: LucideIcon
  label: string
  on: boolean
  unread?: number
  onClick: () => void
}

function Tab({ icon: Icon, label, on, unread = 0, onClick, ...rest }: TabProps) {
  return (
    <button
      type="button"
      className="phone-tab"
      aria-label={[label, unread > 0 && `${unread} unread`].filter(Boolean).join(', ')}
      aria-current={on ? 'page' : undefined}
      onClick={onClick}
      {...rest}
    >
      <span className="phone-tab-icon">
        <Icon size={22} aria-hidden="true" />
        {unread > 0 && (
          <span className="phone-tab-count" aria-hidden="true">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </span>
      <span className="phone-tab-name truncate">{label}</span>
    </button>
  )
}

function StatusTab({ on, onClick }: Pick<TabProps, 'on' | 'onClick'>) {
  const fresh = useStatusGroups().filter((g) => g.firstNew >= 0).length
  return <Tab icon={CircleDashed} label="Status" on={on} unread={fresh} onClick={onClick} />
}

function MailTab({ on }: Pick<TabProps, 'on'>) {
  const unread = useStore((s) => s.mail.boxes.reduce((n, b) => n + b.unread, 0))
  return (
    <Tab
      icon={Mail}
      label="Mail"
      on={on}
      unread={unread}
      onClick={() => useStore.getState().openMail()}
    />
  )
}

/** The pages of Atrium along the bottom of a phone. The networks are above the chats there. */
export function PhoneBar() {
  const { unread, hasStatus, hasChannels } = useRail()
  const view = useStore((s) => s.view)
  const tab = useStore((s) => s.tab)
  const dark = useStore((s) => resolveTheme(s.prefs.theme) === 'dark')
  const talking = useHands((h) => h.on)
  const ai = useAiReady()
  const { setTab, setNetworkFilter, setLabelFilter, setView, openSettings, toggleTheme } =
    useStore.getState()
  const list = view === 'inbox' ? tab : null
  const chats = list !== null && list !== 'channels' && list !== 'archived'
  // Mail takes the place of the channels, which are then under More.
  const channelTab = hasChannels && isWebVersion

  const show = (to: 'all' | 'channels' | 'archived'): void => {
    setNetworkFilter(null)
    setLabelFilter(null)
    setTab(to)
  }
  const showChats = (): void => {
    // A second tap goes back to the top of the list, as in other apps.
    if (chats) document.querySelector('.inbox-list')?.scrollTo({ top: 0, behavior: 'smooth' })
    show('all')
  }

  return (
    <nav className="phone-bar" aria-label="Pages">
      <Tab
        icon={MessageCircle}
        label="Chats"
        on={chats}
        unread={unread.total}
        onClick={showChats}
      />
      {!isWebVersion && <MailTab on={view === 'mail'} />}
      {hasStatus && <StatusTab on={view === 'status'} onClick={() => setView('status')} />}
      {channelTab && (
        <Tab
          icon={Megaphone}
          label="Channels"
          on={list === 'channels'}
          unread={unread.channels}
          onClick={() => show('channels')}
        />
      )}
      <Tab
        icon={Settings}
        label="Settings"
        on={view === 'settings'}
        onClick={() => openSettings()}
      />
      <Popover
        label="More"
        side="top"
        trigger={(p) => (
          <Tab
            icon={Ellipsis}
            label="More"
            on={
              list === 'archived' ||
              (list === 'channels' && !channelTab) ||
              ['today', 'files', 'ask', 'stats', 'add-account', 'move-accounts'].includes(view)
            }
            {...p}
          />
        )}
      >
        {(close) => {
          const item = (Icon: LucideIcon, label: string, run: () => void) => (
            <button
              key={label}
              type="button"
              className="menu-item"
              onClick={() => {
                close()
                run()
              }}
            >
              <Icon size={18} aria-hidden="true" />
              <span>{label}</span>
            </button>
          )
          return (
            <>
              {item(CalendarCheck, 'Today', () => setView('today'))}
              {hasChannels && !channelTab && item(Megaphone, 'Channels', () => show('channels'))}
              {item(Archive, 'Archived', () => show('archived'))}
              {item(Images, 'Files', () => setView('files'))}
              {ai &&
                item(Sparkles, 'Ask your messages', () =>
                  useStore.setState({ view: 'ask', askIn: null }),
                )}
              {item(ChartNoAxesColumn, 'Numbers', () => setView('stats'))}
              {item(Plus, 'Add account', () => setView('add-account'))}
              {!isWebVersion &&
                item(AudioLines, talking ? 'Stop hands-free' : 'Hands-free', () =>
                  useHands.getState().toggle(),
                )}
              {item(
                dark ? Sun : Moon,
                dark ? 'Switch to light mode' : 'Switch to dark mode',
                toggleTheme,
              )}
            </>
          )
        }}
      </Popover>
    </nav>
  )
}
