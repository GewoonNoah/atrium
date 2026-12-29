import { ArrowLeft, ChevronRight, Search, X } from 'lucide-react'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { PageBoundary } from '@/components/ErrorBoundary'
import { usePhone } from '@/hooks/useNarrow'
import { comboOf, showCombo } from '@/lib/hotkeys'
import { isComposing } from '@/lib/keys'
import { isTouch } from '@/lib/screen'
import { useStore } from '@/store'
import type { SettingsSection } from '@/store/types'
import { SampleOnly } from './Sample'
import { AboutSettings } from './settings-parts/About'
import { AccountsSettings } from './settings-parts/Accounts'
import { AppearanceSettings } from './settings-parts/Appearance'
import { ExtrasSettings } from './settings-parts/Extras'
import { HandsfreeSettings } from './settings-parts/Handsfree'
import { NotificationSettings } from './settings-parts/Notifications'
import { PrivacySettings } from './settings-parts/Privacy'
import { RuleSettings } from './settings-parts/RuleSettings'
import { ShortcutSettings } from './settings-parts/Shortcuts'
import { SystemSettings } from './settings-parts/System'
import { CloudPage, SyncSettings } from './sync'
import { WritingSettings } from './settings-parts/Writing'
import {
  SECTION_HINTS,
  SECTION_ICONS,
  SECTION_TITLES,
  type SettingEntry,
} from './settings-parts/kit'
import { isHere, SETTING_ENTRIES } from './settings-parts/entries'
import { searchSettings } from './settings-parts/search'

const PAGES: Partial<Record<SettingsSection, () => ReactNode>> = {
  accounts: () => <AccountsSettings />,
  sync: () => <SyncSettings />,
  cloud: () => <CloudPage />,
  appearance: () => <AppearanceSettings />,
  privacy: () => <PrivacySettings />,
  notifications: () => <NotificationSettings />,
  writing: () => <WritingSettings />,
  rules: () => <RuleSettings />,
  shortcuts: () => <ShortcutSettings />,
  handsfree: () => <HandsfreeSettings />,
  extras: () => <ExtrasSettings />,
  system: () => <SystemSettings />,
  about: () => <AboutSettings />,
}

/** What most people look for comes first, and needs no name above it. */
const MENU: { title: string; plain?: boolean; sections: SettingsSection[] }[] = [
  {
    title: 'General',
    plain: true,
    sections: ['accounts', 'notifications', 'privacy', 'appearance'],
  },
  { title: 'Chats', sections: ['writing', 'rules', 'shortcuts'] },
  { title: 'Help from AI', sections: ['extras', 'handsfree'] },
  { title: 'App', sections: ['sync', 'cloud', 'system', 'about'] },
]

export function Settings() {
  const section = useStore((s) => s.settingsSection)
  const sample = useStore((s) => s.sample)
  const phone = usePhone()
  const pageOpen = useStore((s) => s.settingsPage)
  const { openSettings, setView } = useStore.getState()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const target = useStore((s) => s.settingsTarget)
  const body = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const searching = query.trim() !== ''

  const results = useMemo(() => searchSettings(SETTING_ENTRIES, query, SECTION_TITLES), [query])

  const find = (value: string): void => {
    setQuery(value)
    setActive(0)
    body.current?.scrollTo({ top: 0 })
  }

  // The keys that search a chat search the settings here.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const { dialog, paletteOpen } = useStore.getState()
      if (event.defaultPrevented || dialog || paletteOpen || comboOf(event) !== 'mod+f') return
      event.preventDefault()
      search.current?.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    body.current?.scrollTo({ top: 0 })
  }, [section, pageOpen])

  // Scrolls to the setting that a search result pointed at, once its page is shown.
  useEffect(() => {
    if (!target) return
    // The command bar can point at a setting while the results of a search are still shown.
    setQuery('')
    const show = (el: HTMLElement): void => {
      const fold = el.closest('details')
      if (fold) fold.open = true
      el.scrollIntoView({ block: 'center' })
      el.classList.add('flash')
      setTimeout(() => el.classList.remove('flash'), 1600)
      // A key or an address can be typed or pasted at once.
      if (!isTouch()) el.querySelector<HTMLElement>('input.input')?.focus({ preventScroll: true })
    }
    // Pages load some rows later.
    let tries = 0
    const look = (): void => {
      const el = document.getElementById(`s-${target}`)
      if (el) return show(el)
      if (++tries < 15) setTimeout(look, 100)
    }
    look()
    useStore.setState({ settingsTarget: null })
  }, [target, section])

  const go = (entry: SettingEntry): void => {
    find('')
    openSettings(entry.section, entry.id)
  }

  const onSearchKey = (e: ReactKeyboardEvent): void => {
    if (isComposing(e.nativeEvent)) return
    if (e.key === 'Escape' && query) {
      e.stopPropagation()
      find('')
    } else if (e.key === 'Enter' && results[active]) go(results[active])
    else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && results.length > 0) {
      e.preventDefault()
      const next = (active + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length
      setActive(next)
      document.getElementById(`found-${next}`)?.scrollIntoView({ block: 'nearest' })
    }
  }

  const page = PAGES[section] ?? PAGES.accounts
  return (
    <main
      className={`settings ${searching ? 'searching' : ''} ${pageOpen && !searching ? 'page-open' : ''}`}
    >
      <nav aria-label="Settings">
        <header>
          <button
            className="icon-btn"
            type="button"
            aria-label="Back to the inbox"
            title="Back to the inbox"
            onClick={() => setView('inbox')}
          >
            <ArrowLeft size={17} aria-hidden="true" />
          </button>
          <h1>Settings</h1>
        </header>
        <div className="settings-search">
          <Search size={15} aria-hidden="true" />
          <input
            ref={search}
            type="text"
            role="combobox"
            aria-expanded={searching}
            aria-controls="settings-found"
            aria-activedescendant={searching && results[active] ? `found-${active}` : undefined}
            autoComplete="off"
            spellCheck={false}
            value={query}
            placeholder="Search"
            aria-label="Search settings"
            onChange={(e) => find(e.target.value)}
            onKeyDown={onSearchKey}
          />
          {query ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                find('')
                search.current?.focus()
              }}
            >
              <X size={14} aria-hidden="true" />
            </button>
          ) : (
            !phone && (
              <span className="kbd" aria-hidden="true">
                {showCombo('mod+f')}
              </span>
            )
          )}
        </div>
        {MENU.map((group) => (
          <div className="settings-group" role="group" aria-label={group.title} key={group.title}>
            {!group.plain && (
              <span className="settings-group-title" aria-hidden="true">
                {group.title}
              </span>
            )}
            {group.sections.filter(isHere).map((id) => {
              const Icon = SECTION_ICONS[id]
              return (
                <button
                  key={id}
                  type="button"
                  className="settings-tab"
                  aria-current={!phone && !searching && section === id ? 'page' : undefined}
                  onClick={() => {
                    find('')
                    openSettings(id)
                  }}
                >
                  <Icon size={16} aria-hidden="true" />
                  <span className="truncate">{SECTION_TITLES[id]}</span>
                  {phone && <ChevronRight size={16} aria-hidden="true" />}
                </button>
              )
            })}
          </div>
        ))}
      </nav>
      <div className="settings-body scroll" ref={body}>
        <div>
          {searching ? (
            <>
              <header>
                <h2>Results</h2>
              </header>
              {results.length === 0 && (
                <p className="fine" role="status">
                  No setting matches “{query.trim()}”.
                </p>
              )}
              <ul
                className="search-results"
                id="settings-found"
                role="listbox"
                aria-label="Results"
                hidden={results.length === 0}
              >
                {results.map((e, i) => {
                  const Icon = SECTION_ICONS[e.section]
                  return (
                    <li
                      key={e.id}
                      id={`found-${i}`}
                      role="option"
                      aria-selected={i === active}
                      onMouseMove={() => setActive(i)}
                      onClick={() => go(e)}
                    >
                      <Icon size={16} aria-hidden="true" />
                      <b className="truncate">{e.title}</b>
                      <span>{SECTION_TITLES[e.section]}</span>
                    </li>
                  )
                })}
              </ul>
            </>
          ) : (
            <>
              <header>
                {phone && (
                  <button
                    className="icon-btn settings-back"
                    type="button"
                    aria-label="Back to all settings"
                    onClick={() => useStore.setState({ settingsPage: false })}
                  >
                    <ArrowLeft size={20} aria-hidden="true" />
                  </button>
                )}
                {/* On a phone the title above the list of pages is not there. */}
                {phone && <h1 className="sr-only">Settings</h1>}
                <h2>{SECTION_TITLES[section]}</h2>
                {SECTION_HINTS[section] && <p>{SECTION_HINTS[section]}</p>}
              </header>
              <PageBoundary resetKey={section}>
                {sample && (section === 'sync' || section === 'cloud') ? <SampleOnly /> : page?.()}
              </PageBoundary>
            </>
          )}
        </div>
      </div>
    </main>
  )
}
