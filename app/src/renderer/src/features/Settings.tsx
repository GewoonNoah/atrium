import { ArrowLeft, ChevronRight, Search, X } from 'lucide-react'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { usePhone } from '@/hooks/useNarrow'
import { HOTKEYS, comboOf, showCombo } from '@/lib/hotkeys'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import type { SettingsSection } from '@/store/types'
import { SampleOnly } from './Sample'
import { AboutSettings } from './settings-parts/About'
import { AccountsSettings } from './settings-parts/Accounts'
import { appearanceEntries } from './customize/AppearanceSettings'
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

/** Hands-free belongs to the computer with the core, and a browser cannot reach that part of it. */
const isHere = (section: SettingsSection): boolean => !isWebVersion || section !== 'handsfree'

const MENU: { title: string; sections: SettingsSection[] }[] = [
  { title: 'Connections', sections: ['accounts', 'sync', 'cloud'] },
  {
    title: 'Chats',
    sections: ['notifications', 'privacy', 'writing', 'rules', 'shortcuts'],
  },
  { title: 'Help from AI', sections: ['extras', 'handsfree'] },
  { title: 'App', sections: ['appearance', 'system', 'about'] },
]

const INDEX: SettingEntry[] = [
  {
    id: 'add-account',
    section: 'accounts',
    title: 'Add account',
    words: 'connect sign in whatsapp telegram network',
  },
  {
    id: 'move-accounts',
    section: 'accounts',
    title: 'Bring accounts over from another app',
    words: 'beeper import switch migrate transfer move texts',
  },
  {
    id: 'add-mailbox',
    section: 'accounts',
    title: 'Mailboxes',
    words: 'mail email outlook gmail imap add password',
  },
  {
    id: 'mail-in-inbox',
    section: 'accounts',
    title: 'Mail among your chats',
    words: 'email merge combine one list together unified inbox',
  },
  {
    id: 'mail-awake',
    section: 'accounts',
    title: 'Web mailboxes that stay awake',
    words: 'mail outlook memory sleep',
  },
  {
    id: 'mail-check',
    section: 'accounts',
    title: 'Look for new mail in the others',
    words: 'mail outlook interval minutes unread check',
  },
  {
    id: 'mail-index',
    section: 'accounts',
    title: 'Search all mail on this computer',
    words: 'mail find archive offline index disk',
  },
  {
    id: 'mail-links',
    section: 'accounts',
    title: 'Open mail links in Atrium',
    words: 'mailto default app email address',
  },
  {
    id: 'agents-mail',
    section: 'extras',
    title: 'What agents may do with your mail',
    words: 'mcp ai claude codex read send email permission',
  },
  {
    id: 'agents',
    section: 'extras',
    title: 'Let AI agents use Atrium',
    words:
      'mcp cli command line terminal send read messages permission claude code codex assistant connect automate',
  },
  ...appearanceEntries,
  {
    id: 'sync',
    section: 'sync',
    title: 'Sign in to sync',
    words: 'account other computer settings labels recovery key backup',
  },
  {
    id: 'cloud',
    section: 'cloud',
    title: 'Atrium in the cloud',
    words: 'server always on laptop computer off web hosted',
  },
  {
    id: 'web-access',
    section: 'cloud',
    title: 'Open this computer elsewhere',
    words: 'web website online phone anywhere remote',
  },
  {
    id: 'web-mail',
    section: 'cloud',
    title: 'Mail in the browser too',
    words: 'web website online phone mailbox remote',
  },
  {
    id: 'mirror',
    section: 'accounts',
    title: 'Repeat pin, mute and unread on the network',
    words: 'sync phone whatsapp pin mute',
  },
  {
    id: 'read-privately',
    section: 'privacy',
    title: 'Read privately by default',
    words: 'incognito private always every chat receipts typing',
  },
  {
    id: 'hide-receipts',
    section: 'privacy',
    title: 'Hide read receipts',
    words: 'seen blue ticks incognito private',
  },
  {
    id: 'hide-typing',
    section: 'privacy',
    title: 'Hide that I am typing',
    words: 'typing indicator incognito',
  },
  { id: 'hide-deleted', section: 'privacy', title: 'Hide deleted messages', words: 'removed' },
  {
    id: 'keep-vanishing',
    section: 'privacy',
    title: 'Keep view-once and disappearing messages',
    words: 'save encrypted timer expire',
  },
  {
    id: 'typed',
    section: 'privacy',
    title: 'Show who typed, but sent nothing',
    words: 'typing indicator gave up draft unsent',
  },
  {
    id: 'typed-online',
    section: 'privacy',
    title: 'Also when no chat is open',
    words: 'typing online whatsapp messenger presence always every chat',
  },
  {
    id: 'notify',
    section: 'notifications',
    title: 'Notify me about new messages',
    words: 'alerts desktop',
  },
  {
    id: 'preview',
    section: 'notifications',
    title: 'Show message text',
    words: 'preview notification hide',
  },
  {
    id: 'notify-reactions',
    section: 'notifications',
    title: 'Reactions to your messages',
    words: 'emoji like heart notify alert',
  },
  {
    id: 'copy-codes',
    section: 'notifications',
    title: 'Copy sign-in codes by themselves',
    words: 'otp 2fa verification clipboard sms automatic',
  },
  { id: 'sound', section: 'notifications', title: 'Sound for new messages', words: 'tone ding' },
  {
    id: 'quiet',
    section: 'notifications',
    title: 'Pause notifications',
    words: 'pause quiet silence mute focus',
  },
  {
    id: 'enter-sends',
    section: 'writing',
    title: 'Send with Enter or Ctrl and Enter',
    words: 'new line return key cmd',
  },
  {
    id: 'format-bar',
    section: 'writing',
    title: 'Formatting buttons',
    words: 'bold italic strikethrough code toolbar selection',
  },
  { id: 'spellcheck', section: 'writing', title: 'Check spelling', words: 'spell typo red line' },
  {
    id: 'smileys',
    section: 'writing',
    title: 'Turn smileys into emoji',
    words: 'emoticon convert automatic',
  },
  { id: 'undo-send', section: 'writing', title: 'Undo send', words: 'take back delay' },
  {
    id: 'play-next-voice',
    section: 'shortcuts',
    title: 'Play voice messages one after another',
    words: 'audio autoplay next automatic',
  },
  {
    id: 'read-on-archive',
    section: 'shortcuts',
    title: 'Mark as read when you archive',
    words: 'unread automatic',
  },
  {
    id: 'quick-reactions',
    section: 'shortcuts',
    title: 'Your reactions',
    words: 'emoji favourite like heart thumb quick',
  },
  {
    id: 'reaction-click',
    section: 'shortcuts',
    title: 'Click on a reaction',
    words: 'emoji who toggle',
  },
  {
    id: 'hover-emoji',
    section: 'shortcuts',
    title: 'Reactions when you point at a message',
    words: 'hover emoji toolbar',
  },
  {
    id: 'hover-buttons',
    section: 'shortcuts',
    title: 'Buttons when you point at a message',
    words: 'hover toolbar reply forward copy bookmark',
  },
  {
    id: 'double-click',
    section: 'shortcuts',
    title: 'Double click beside a message',
    words: 'reply mouse gesture',
  },
  {
    id: 'double-click-text',
    section: 'shortcuts',
    title: 'Double click on the text of a message',
    words: 'like mouse gesture word',
  },
  {
    id: 'middle-click',
    section: 'shortcuts',
    title: 'Middle mouse button on a message',
    words: 'wheel click gesture',
  },
  {
    id: 'swipe-reply',
    section: 'shortcuts',
    title: 'Swipe to answer',
    words: 'trackpad reply gesture two fingers',
  },
  {
    id: 'row-actions',
    section: 'shortcuts',
    title: 'Buttons when you point at a chat',
    words: 'hover inbox archive read pin mute',
  },
  {
    id: 'row-double-click',
    section: 'shortcuts',
    title: 'Double click on a chat',
    words: 'inbox mouse window gesture',
  },
  {
    id: 'row-middle-click',
    section: 'shortcuts',
    title: 'Middle mouse button on a chat',
    words: 'inbox wheel gesture',
  },
  {
    id: 'row-swipe-left',
    section: 'shortcuts',
    title: 'Swipe a chat to the left or right',
    words: 'inbox trackpad archive gesture',
  },
  {
    id: 'writing-style',
    section: 'writing',
    title: 'Your writing style',
    words: 'tone voice ai agent analyse how i write',
  },
  {
    id: 'snippets',
    section: 'writing',
    title: 'Snippets',
    words: 'canned replies templates text shortcuts slash',
  },
  { id: 'new-label', section: 'writing', title: 'Labels', words: 'tags order edit create' },
  {
    id: 'new-rule',
    section: 'rules',
    title: 'Rules for chats',
    words: 'filter automatic label archive mute sort automation',
  },
  ...(isWebVersion
    ? [
        {
          id: 'push',
          section: 'notifications' as const,
          title: 'Notifications on this device',
          words: 'push phone iphone android browser alerts',
        },
      ]
    : []),
  {
    id: 'alert-words',
    section: 'notifications',
    title: 'Words that always notify',
    words: 'keyword name mention alert muted highlight',
  },
  {
    id: 'global-hotkey',
    section: 'shortcuts',
    title: 'Show Atrium from anywhere',
    words: 'global hotkey shortcut keyboard',
  },
  {
    id: 'speech-model',
    section: 'extras',
    title: 'Speech as text',
    words: 'voice messages transcribe transcription speech model whisper download mp3 hands-free',
  },
  {
    id: 'voice-text',
    section: 'extras',
    title: 'Turn new voice messages into text',
    words: 'transcribe automatic',
  },
  {
    id: 'ai-url',
    section: 'extras',
    title: 'AI service address',
    words: 'openai summary translate',
  },
  { id: 'ai-model', section: 'extras', title: 'AI model', words: 'gpt summarise' },
  {
    id: 'ai-transcribe',
    section: 'extras',
    title: 'Voice message model',
    words: 'transcribe whisper speech',
  },
  { id: 'ai-language', section: 'extras', title: 'AI language', words: 'translate summary' },
  { id: 'ai-key', section: 'extras', title: 'AI key', words: 'api secret token' },
  {
    id: 'hf-on',
    section: 'handsfree',
    title: 'Hands-free',
    words: 'voice talk speak listen microphone airpods speakers stem praten',
  },
  { id: 'hf-wake', section: 'handsfree', title: 'Listen for “Atrium”', words: 'wake word always' },
  { id: 'hf-voice', section: 'handsfree', title: 'Voice', words: 'speech speed language' },
  {
    id: 'hf-agents',
    section: 'handsfree',
    title: 'Start agents in T3 Code by voice',
    words: 'coding agent project',
  },
  {
    id: 'hf-phone',
    section: 'handsfree',
    title: 'Use your phone, watch and AirPods',
    words: 'siri shortcuts android iphone apple watch homepod tunnel tailscale cloudflare',
  },
  { id: 'hf-push', section: 'handsfree', title: 'Notify my phone', words: 'ntfy push agent done' },
  { id: 'giphy-key', section: 'writing', title: 'Giphy key', words: 'gif api' },
  { id: 'tray', section: 'system', title: 'Keep running in the tray', words: 'background close' },
  { id: 'login', section: 'system', title: 'Open at login', words: 'startup autostart boot' },
  { id: 'proxy', section: 'system', title: 'Proxy', words: 'network socks vpn' },
  {
    id: 'ui-language',
    section: 'system',
    title: 'Interface language',
    words:
      'english dutch nederlands german deutsch french français spanish español taal sprache langue idioma translation',
  },
  {
    id: 'backup',
    section: 'system',
    title: 'Make a backup',
    words: 'save copy encrypted password',
  },
  {
    id: 'restore',
    section: 'system',
    title: 'Restore a backup',
    words: 'import move new computer',
  },
  { id: 'storage', section: 'system', title: 'Storage', words: 'disk space media clean up' },
  { id: 'export', section: 'system', title: 'Export a chat', words: 'save backup download' },
  {
    id: 'star',
    section: 'about',
    title: 'Give Atrium a star on GitHub',
    words: 'support rate review like',
  },
  { id: 'update', section: 'about', title: 'Check for updates', words: 'version new release' },
  { id: 'auto-update', section: 'about', title: 'Update automatically', words: 'download version' },
  { id: 'beta-updates', section: 'about', title: 'Get betas', words: 'beta stable version early' },
  {
    id: 'whats-new',
    section: 'about',
    title: 'What’s new',
    words: 'changelog changes release notes',
  },
  { id: 'licence', section: 'about', title: 'Licence', words: 'agpl open source' },
  {
    id: 'notices',
    section: 'about',
    title: 'Open source notices',
    words: 'licences libraries credits',
  },
  ...HOTKEYS.map<SettingEntry>((h) => ({
    id: `hotkey-${h.id}`,
    section: 'shortcuts',
    title: h.label,
    words: 'hotkey keyboard toets sneltoets',
  })),
]

export function Settings() {
  const section = useStore((s) => s.settingsSection)
  const sample = useStore((s) => s.sample)
  const phone = usePhone()
  const pageOpen = useStore((s) => s.settingsPage)
  const { openSettings, setView } = useStore.getState()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [target, setTarget] = useState<string | null>(null)
  const body = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const searching = query.trim() !== ''

  const results = useMemo(
    () =>
      searchSettings(
        INDEX.filter((e) => isHere(e.section)),
        query,
        SECTION_TITLES,
      ),
    [query],
  )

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
    const show = (el: HTMLElement): void => {
      const fold = el.closest('details')
      if (fold) fold.open = true
      el.scrollIntoView({ block: 'center' })
      el.classList.add('flash')
      setTimeout(() => el.classList.remove('flash'), 1600)
    }
    // Pages load some rows later, and rows under "More options" only exist once it is open.
    let tries = 0
    const look = (): void => {
      const el = document.getElementById(`s-${target}`)
      if (el) return show(el)
      document.querySelector<HTMLButtonElement>('.ap-more[aria-expanded="false"]')?.click()
      if (++tries < 15) setTimeout(look, 100)
    }
    look()
    setTarget(null)
  }, [target, section])

  const go = (entry: SettingEntry): void => {
    find('')
    openSettings(entry.section)
    setTarget(entry.id)
  }

  const onSearchKey = (e: ReactKeyboardEvent): void => {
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
            <span className="settings-group-title" aria-hidden="true">
              {group.title}
            </span>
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
                <h2>{SECTION_TITLES[section]}</h2>
                {SECTION_HINTS[section] && <p>{SECTION_HINTS[section]}</p>}
              </header>
              {sample && (section === 'sync' || section === 'cloud') ? <SampleOnly /> : page?.()}
            </>
          )}
        </div>
      </div>
    </main>
  )
}
