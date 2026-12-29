import { useEffect, useMemo, useState } from 'react'
import type { DesktopSettings } from '@shared/ipc'
import { LANGUAGES, languages } from '@shared/languages'
import { getClient } from '@/api/session'
import type { Chat, Storage } from '@/api/types'
import { MicSelect } from '@/components/MicSelect'
import { useMicrophones } from '@/hooks/useMicrophones'
import { startAgain } from '@/lib/page'
import type { UiLanguage } from '@/lib/i18n'
import { isWebVersion } from '@/lib/web'
import { formatFileSize } from '@/lib/time'
import { useStore } from '@/store'
import { matches } from '../commands'
import { errorMessage } from '../dialogs/kit'
import { useOtherComputer } from '../sync/elsewhere'
import { BackupGroup } from './Backup'
import { ShareSettings } from './ShareSettings'
import { Group, Problem, Row, Switch, TextSetting, hasBridge } from './kit'

const checkProxy = (v: string): string | null => {
  if (!v) return null
  try {
    const u = new URL(v)
    return ['http:', 'https:', 'socks5:'].includes(u.protocol)
      ? null
      : 'Start with http://, https:// or socks5://'
  } catch {
    return 'That is not an address. Example: socks5://127.0.0.1:1080'
  }
}

export function SystemSettings() {
  // A backup of made-up chats is of no use, and one that is put back there would be lost.
  const sample = useStore((s) => s.sample)
  return (
    <>
      <Group title={isWebVersion ? 'This browser' : 'This computer'}>
        <LanguageRow />
        <MicrophoneRow />
        <Desktop />
      </Group>
      <StorageGroup />
      {!sample && <BackupGroup />}
      <ExportGroup />
      <ShareSettings />
    </>
  )
}

function Desktop() {
  const supported = hasBridge('getDesktopSettings') && hasBridge('setDesktopSettings')
  const [settings, setSettings] = useState<DesktopSettings | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (supported)
      void window.atrium
        ?.getDesktopSettings()
        .then(setSettings)
        .catch(() => undefined)
  }, [supported])

  if (!supported || !settings) return null
  const change = async (patch: Partial<DesktopSettings>): Promise<void> => {
    setError(null)
    try {
      setSettings(await window.atrium!.setDesktopSettings(patch))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work. Try again.')
    }
  }
  return (
    <>
      <Switch
        id="tray"
        title="Keep running in the tray"
        hint="Closing the window leaves Atrium running, so messages keep arriving."
        checked={settings.tray}
        onChange={(v) => void change({ tray: v })}
      />
      <Switch
        id="login"
        title="Open at login"
        hint="Start Atrium when you sign in to your computer."
        checked={settings.openAtLogin}
        onChange={(v) => void change({ openAtLogin: v })}
      />
      <TextSetting
        id="proxy"
        title="Proxy"
        hint="Leave empty to follow your computer’s settings. Changing it restarts connections."
        value={settings.proxy}
        placeholder="socks5://127.0.0.1:1080"
        validate={checkProxy}
        onCommit={(v) => void change({ proxy: v })}
      />
      {error && (
        <div className="srow">
          <Problem text={error} />
        </div>
      )}
    </>
  )
}

function MicrophoneRow() {
  const list = useMicrophones()
  return (
    <Row
      id="microphone"
      title="Microphone"
      hint={
        list.length > 0
          ? 'For voice messages, calls and hands-free.'
          : 'For voice messages, calls and hands-free. You can choose one after you used the microphone once.'
      }
    >
      <MicSelect list={list} className="field" />
    </Row>
  )
}

/** Texts are read when the window opens, so a change opens it again. Drafts are kept. */
function LanguageRow() {
  const value = useStore((s) => s.prefs.uiLanguage)
  return (
    <Row
      id="ui-language"
      title="Interface language"
      hint="Atrium opens again in the language you choose."
    >
      <select
        className="input field"
        aria-label="Interface language"
        value={value}
        onChange={(e) => {
          useStore.getState().setPref('uiLanguage', e.target.value as UiLanguage)
          useStore.getState().flushHeld()
          setTimeout(startAgain, 400)
        }}
      >
        {languages.map((l) => (
          <option key={l} value={l} lang={l}>
            {LANGUAGES[l].name}
          </option>
        ))}
        <option value="system">The same as my computer</option>
      </select>
    </Row>
  )
}

function StorageGroup() {
  const elsewhere = useOtherComputer()
  const [storage, setStorage] = useState<Storage | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = (): void => {
    getClient()
      .storage()
      .then(setStorage)
      .catch(() => setError('Could not read the storage use.'))
  }
  useEffect(load, [])

  const clean = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const { freed_bytes } = await getClient().cleanStorage()
      setMessage(freed_bytes > 0 ? `Freed ${formatFileSize(freed_bytes)}.` : 'Nothing to clean up.')
      load()
    } catch (e) {
      setError(errorMessage(e, 'Could not clean up. Try again.'))
    }
    setBusy(false)
  }

  return (
    <Group title="Storage">
      <Row
        id="storage"
        title="Photos, videos and files"
        hint={
          storage
            ? elsewhere
              ? `${formatFileSize(storage.media_bytes)} on the computer with your chats, of which ${formatFileSize(storage.unused_bytes)} is no longer used by any message. Clean up in Atrium on that computer.`
              : `${formatFileSize(storage.media_bytes)} on this computer, of which ${formatFileSize(storage.unused_bytes)} is no longer used by any message.`
            : error
              ? undefined
              : 'Reading…'
        }
      >
        {!elsewhere && (
          <button
            type="button"
            className="btn"
            disabled={busy || !storage || storage.unused_bytes === 0}
            onClick={() => void clean()}
          >
            {busy ? 'Cleaning…' : 'Clean up'}
          </button>
        )}
      </Row>
      {(message || error) && (
        <div className="srow">
          {error ? <Problem text={error} /> : <span className="fine">{message}</span>}
        </div>
      )}
    </Group>
  )
}

function ExportGroup() {
  const chats = useStore((s) => s.chats)
  const [query, setQuery] = useState('')
  const [chat, setChat] = useState<Chat | null>(null)
  const [format, setFormat] = useState<'txt' | 'json'>('txt')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const results = useMemo(
    () =>
      query.trim()
        ? Object.values(chats)
            .filter((c) => matches(query, c.title))
            .slice(0, 6)
        : [],
    [chats, query],
  )

  const run = async (): Promise<void> => {
    if (!chat) return
    setBusy(true)
    setError(null)
    try {
      const blob = await getClient().exportChat(chat.id, format)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${chat.title.replace(/[^\w -]+/g, '').trim() || 'chat'}.${format}`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    } catch (e) {
      setError(errorMessage(e, 'Could not export. Try again.'))
    }
    setBusy(false)
  }

  return (
    <Group title="Export" summary="Save a chat as a file" fold>
      <Row
        id="export"
        title="Export a chat"
        hint="Saves the messages of one chat as a file you can keep."
        stacked
      >
        {chat ? (
          <div className="secret">
            <span className="chip">{chat.title}</span>
            <button type="button" className="btn" onClick={() => setChat(null)}>
              Change
            </button>
          </div>
        ) : (
          <>
            <input
              className="input"
              aria-label="Find a chat to export"
              placeholder="Search for a chat…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {results.length > 0 && (
              <ul className="export-results">
                {results.map((c) => (
                  <li key={c.id}>
                    <button type="button" className="menu-item" onClick={() => setChat(c)}>
                      <span className="truncate">{c.title}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        <div className="secret">
          <select
            className="input select"
            aria-label="File type"
            value={format}
            onChange={(e) => setFormat(e.target.value as 'txt' | 'json')}
          >
            <option value="txt">Readable text (.txt)</option>
            <option value="json">All details (.json)</option>
          </select>
          <button type="button" className="btn" disabled={!chat || busy} onClick={() => void run()}>
            {busy ? 'Exporting…' : 'Export'}
          </button>
        </div>
        {error && <Problem text={error} />}
      </Row>
    </Group>
  )
}
