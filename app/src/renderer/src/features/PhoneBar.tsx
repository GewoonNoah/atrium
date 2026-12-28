import {
  AudioLines,
  Check,
  Ellipsis,
  Laptop,
  Moon,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Sun,
  type LucideIcon,
} from 'lucide-react'
import { Popover } from '@/components/Popover'
import { Tick } from '@/components/Tick'
import { PHONE_PAGES, usePhoneTabs } from '@/hooks/usePhoneTabs'
import { useStatusGroups } from '@/hooks/useStatusGroups'
import { ALL_INBOXES } from '@/lib/mail'
import { useHands } from '@/lib/handsfree'
import { PHONE_TABS, type PhoneTab } from '@/lib/phoneTabs'
import { resolveTheme } from '@/lib/theme'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { useAiReady } from './chatActions'
import { BOTH_LABEL, toggleBoth, useBoth } from './sync/both'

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
      <Tick />
    </button>
  )
}

function StatusTab(props: TabProps) {
  const fresh = useStatusGroups().filter((g) => g.firstNew >= 0).length
  return <Tab {...props} unread={fresh} />
}

function MailTab(props: TabProps) {
  const unread = useStore((s) => s.mail.boxes.reduce((n, b) => n + b.unread, 0))
  return <Tab {...props} unread={unread} />
}

function show(to: 'all' | 'channels' | 'archived'): void {
  const s = useStore.getState()
  s.setNetworkFilter(null)
  s.setLabelFilter(null)
  s.setTab(to)
}

function open(page: PhoneTab): void {
  const s = useStore.getState()
  if (page === 'chats') show('all')
  else if (page === 'channels' || page === 'archived') show(page)
  else if (page === 'mail') s.openMail(ALL_INBOXES)
  else if (page === 'settings') s.openSettings()
  else s.setView(page)
}

/** The page of the bar that is on the screen, null for one that is only under More. */
function usePage(): PhoneTab | null {
  const view = useStore((s) => s.view)
  const tab = useStore((s) => s.tab)
  const community = useStore((s) => s.communityFilter !== null && s.communityFrom === 'communities')
  if (view === 'inbox' && community) return 'communities'
  if (view === 'inbox') return tab === 'channels' || tab === 'archived' ? tab : 'chats'
  return PHONE_TABS.find((id) => id === view) ?? null
}

/**
 * The pages of Atrium along the bottom of a phone: the ones you chose, and the others under More.
 * The networks are behind the title above the chats there.
 */
export function PhoneBar() {
  const { tabs, empty, rail } = usePhoneTabs()
  const page = usePage()
  const dark = useStore((s) => resolveTheme(s.prefs.theme) === 'dark')
  const talking = useHands((h) => h.on)
  const ai = useAiReady()
  const both = useBoth()
  const others = PHONE_TABS.filter((id) => !tabs.includes(id) && !(empty.has(id) && id !== 'mail'))

  const onTab = (id: PhoneTab): void => {
    // A second tap goes back to the top of the list, as in other apps.
    if (id === 'chats' && page === 'chats')
      document.querySelector('.inbox-list')?.scrollTo({ top: 0, behavior: 'smooth' })
    // In mail it goes one up, to all mailboxes.
    if (id === 'mail' && page === 'mail') {
      document.querySelector('.mail-overview')?.scrollTo({ top: 0, behavior: 'smooth' })
      return useStore.getState().openMailboxes()
    }
    open(id)
  }

  return (
    <nav className="phone-bar" aria-label="Pages">
      {tabs.map((id) => {
        const props = { ...PHONE_PAGES[id], on: page === id, onClick: () => onTab(id) }
        if (id === 'status') return <StatusTab key={id} {...props} />
        if (id === 'mail') return <MailTab key={id} {...props} />
        const unread =
          id === 'chats' ? rail.unread.total : id === 'channels' ? rail.unread.channels : 0
        return <Tab key={id} {...props} unread={unread} />
      })}
      <Popover
        label="More"
        side="top"
        trigger={(p) => (
          <Tab icon={Ellipsis} label="More" on={!page || !tabs.includes(page)} {...p} />
        )}
      >
        {(close) => {
          const item = (Icon: LucideIcon, label: string, run: () => void, on = false) => (
            <button
              key={label}
              type="button"
              className="menu-item"
              aria-current={on || undefined}
              onClick={() => {
                close()
                run()
              }}
            >
              <Icon size={18} aria-hidden="true" />
              <span>{label}</span>
              {on && <Check size={14} className="menu-check" aria-hidden="true" />}
            </button>
          )
          return (
            <>
              {others.map((id) =>
                item(PHONE_PAGES[id].icon, PHONE_PAGES[id].label, () => open(id)),
              )}
              {ai &&
                item(Sparkles, 'Ask your messages', () =>
                  useStore.setState({ view: 'ask', askIn: null }),
                )}
              <div className="menu-sep" role="separator" />
              {both.can && item(Laptop, BOTH_LABEL, () => toggleBoth(both), both.on)}
              {item(Plus, 'Add account', () => useStore.getState().setView('add-account'))}
              {!isWebVersion &&
                item(AudioLines, talking ? 'Stop hands-free' : 'Hands-free', () =>
                  useHands.getState().toggle(),
                )}
              {item(dark ? Sun : Moon, dark ? 'Switch to light mode' : 'Switch to dark mode', () =>
                useStore.getState().toggleTheme(),
              )}
              {item(SlidersHorizontal, 'Change this bar', () =>
                useStore.getState().openSettings('appearance', 'phone-bar'),
              )}
            </>
          )
        }}
      </Popover>
    </nav>
  )
}
