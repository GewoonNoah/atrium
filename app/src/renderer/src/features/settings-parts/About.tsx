import { ChevronDown, Star } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Logo } from '@/components/Logo'
import { useUpdate } from '@/hooks/useUpdate'
import { LICENSE_NAME, REPO_URL } from '@/lib/app'
import { releaseUrl, updateText } from '@/lib/update'
import { useStore } from '@/store'
import { WhatsNew } from './WhatsNew'
import { Group, Row, Switch } from './kit'

const NOTICES: [string, string][] = [
  ['Electron, electron-updater, React, zustand, qrcode, virtua, emojibase-data', 'MIT'],
  ['lucide-react (icons)', 'ISC'],
  ['Inter, Instrument Sans, JetBrains Mono (typefaces)', 'SIL Open Font License 1.1'],
  [
    'mautrix connectors for WhatsApp, Telegram, Signal, Instagram, Messenger, LinkedIn, Slack, Discord, Google Messages, X and Bluesky',
    'AGPL-3.0',
  ],
  ['mautrix-teams by YourSandwich (Microsoft Teams connector)', 'AGPL-3.0'],
  ['mautrix-go (bridge framework)', 'MPL-2.0'],
  ['whatsmeow (WhatsApp protocol)', 'MPL-2.0'],
]

export function AboutSettings() {
  const health = useStore((s) => s.health)
  const [version, setVersion] = useState('')
  const [notices, setNotices] = useState(false)

  useEffect(() => {
    void window.atrium?.getAppVersion().then(setVersion)
  }, [])

  return (
    <>
      <div className="about">
        <Logo size={48} />
        <p>
          <b>Atrium {version}</b>
          <br />
          Core {health?.version ?? 'unknown'}
          {health?.demo && ' (demo data)'}
        </p>
      </div>
      <Group>
        <Row
          id="star"
          title="Do you like Atrium?"
          hint="Give it a star on GitHub. It is free and helps others find Atrium."
        >
          <a className="btn" href={REPO_URL} target="_blank" rel="noreferrer">
            <Star size={16} aria-hidden="true" />
            Give a star
          </a>
        </Row>
      </Group>
      <Group>
        <Updates />
        <Row
          id="licence"
          title="Licence"
          hint={`Free software under the ${LICENSE_NAME} license. No account needed and no tracking: your messages go straight between this computer and each network.`}
        />
        <Row id="source" title="Source code" hint="Read it, change it, share it.">
          <a className="btn" href={REPO_URL} target="_blank" rel="noreferrer">
            Open on GitHub
          </a>
        </Row>
        <Row title="Something wrong?" hint="Tell us what happened and we will look at it.">
          <a className="btn" href={`${REPO_URL}/issues`} target="_blank" rel="noreferrer">
            Report a problem
          </a>
        </Row>
      </Group>
      <WhatsNew />
      <Group>
        <div className="srow stacked" id="s-notices">
          <button
            type="button"
            className="notices-toggle"
            aria-expanded={notices}
            onClick={() => setNotices((n) => !n)}
          >
            <b>Open source notices</b>
            <ChevronDown size={16} aria-hidden="true" />
          </button>
          {notices && (
            <>
              <ul className="notices">
                {NOTICES.map(([name, licence]) => (
                  <li key={name}>
                    <span>{name}</span>
                    <span className="fine">{licence}</span>
                  </li>
                ))}
              </ul>
              <p className="fine">
                The full licence texts are in the source code. Atrium is not affiliated with any of
                the networks it connects to. Their names belong to their owners.
              </p>
            </>
          )}
        </div>
      </Group>
    </>
  )
}

function Updates() {
  const state = useUpdate()
  const [betas, setBetas] = useState<boolean | null>(null)

  useEffect(() => {
    void window.atrium
      ?.getDesktopSettings?.()
      .then((s) => setBetas(s.betaUpdates))
      .catch(() => undefined)
  }, [])

  if (!state) return null
  const busy = ['checking', 'downloading', 'installing'].includes(state.status)
  const primary =
    state.status === 'ready'
      ? { label: 'Restart to update', run: () => window.atrium!.installUpdate() }
      : state.status === 'available'
        ? { label: 'Download', run: () => window.atrium!.openUpdateDownload() }
        : null
  return (
    <>
      <Row id="update" title="Updates" hint={updateText(state)}>
        {/* Read aloud when the state changes, not at every percent. */}
        <span className="sr-only" role="status" aria-live="polite">
          {state.status === 'downloading' ? 'Downloading the update' : updateText(state)}
        </span>
        {/* Lies on the bottom edge of the row, so nothing moves when it shows. */}
        <progress
          className={`update-progress${state.status === 'downloading' ? '' : ' idle'}`}
          aria-label="Download progress"
          max={100}
          value={state.status === 'downloading' ? state.percent : 0}
        />
        <div className="update-actions">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void window.atrium!.checkForUpdate()}
          >
            Check for updates
          </button>
          {primary && (
            <button
              type="button"
              className="btn primary"
              onClick={() => void primary.run().catch(() => undefined)}
            >
              {primary.label}
            </button>
          )}
          {primary && 'version' in state && state.version && (
            <a className="btn" href={releaseUrl(state.version)} target="_blank" rel="noreferrer">
              What’s new
            </a>
          )}
          {state.status === 'error' && state.version && (
            <a className="btn" href={`${REPO_URL}/releases`} target="_blank" rel="noreferrer">
              Open releases
            </a>
          )}
        </div>
      </Row>
      <Switch
        id="auto-update"
        title="Update automatically"
        hint="Looks for a new version now and then and downloads it. It installs when you restart or quit."
        checked={state.auto}
        onChange={(v) => void window.atrium!.setDesktopSettings({ autoUpdate: v })}
      />
      {betas !== null && (
        <Switch
          id="beta-updates"
          title="Get betas"
          hint="Try new things first, with more rough edges. When off, you stay on this version until a newer stable one is out."
          checked={betas}
          onChange={(v) =>
            void window
              .atrium!.setDesktopSettings({ betaUpdates: v })
              .then((s) => setBetas(s.betaUpdates))
              .catch(() => undefined)
          }
        />
      )}
    </>
  )
}
