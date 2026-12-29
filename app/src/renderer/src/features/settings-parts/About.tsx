import { RefreshCw, Star } from 'lucide-react'
import { useEffect, useState } from 'react'
import { AppLogo } from '@/components/AppLogo'
import { useUpdate } from '@/hooks/useUpdate'
import { LICENSE_NAME, REPO_URL } from '@/lib/app'
import { formatBuild } from '@/lib/time'
import { releaseUrl, updateText } from '@/lib/update'
import { isWebVersion } from '@/lib/web'
import { checkWebUpdate, ownBuild, reloadPage, useWebUpdate } from '@/lib/webUpdate'
import { useStore } from '@/store'
import { WhatsNew } from './WhatsNew'
import { FoldRow, Group, Row, Switch } from './kit'

/** What it is, what it is for, and its licence. */
const NOTICES: [name: string, use: string, licence: string][] = [
  ['Electron, electron-updater, React, zustand, qrcode, virtua', 'The app', 'MIT'],
  ['emojibase-data', 'Emoji', 'MIT'],
  ['lucide-react', 'Icons', 'ISC'],
  ['Inter, Instrument Sans, JetBrains Mono', 'Typefaces', 'SIL OFL 1.1'],
  [
    'mautrix',
    'WhatsApp, Telegram, Signal, Instagram, Messenger, LinkedIn, Slack, Discord, Google Messages, X and Bluesky',
    'AGPL-3.0',
  ],
  ['mautrix-teams', 'Microsoft Teams, by YourSandwich', 'AGPL-3.0'],
  ['mautrix-go', 'The base of the network connectors', 'MPL-2.0'],
  ['whatsmeow', 'The WhatsApp protocol', 'MPL-2.0'],
  ['meowcaller', 'Calls on WhatsApp', 'MIT'],
  ['libsignal', 'The Signal protocol', 'AGPL-3.0'],
  ['roosterjs', 'The mail editor', 'MIT'],
  ['ONNX Runtime', 'Speech to text', 'MIT'],
  ['noble', 'Encryption', 'MIT'],
]

export function AboutSettings() {
  const health = useStore((s) => s.health)
  const [version, setVersion] = useState('')

  useEffect(() => {
    void window.atrium?.getAppVersion().then(setVersion)
  }, [])

  return (
    <>
      <div className="about">
        <AppLogo size={48} />
        <p>
          <b>{isWebVersion ? 'Atrium in the browser' : `Atrium ${version}`}</b>
          <br />
          {ownBuild && (
            <>
              {`Version of ${formatBuild(ownBuild.at)}`}
              <br />
            </>
          )}
          Core {health?.version ?? 'unknown'}
          {health?.demo && ' (demo data)'}
        </p>
      </div>
      <Group>
        {isWebVersion ? <WebUpdates /> : <Updates />}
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
      <WhatsNew />
      <Group>
        <FoldRow
          id="notices"
          title="Open source notices"
          hint="The free software that Atrium is made with, and its licences."
        >
          <ul className="notices">
            {NOTICES.map(([name, use, licence]) => (
              <li key={name}>
                <span className="srow-text">
                  <b translate="no">{name}</b>
                  <span>{use}</span>
                </span>
                <span className="notices-licence" translate="no">
                  {licence}
                </span>
              </li>
            ))}
          </ul>
          <p className="fine">
            The full licence texts are in the source code. Atrium is not affiliated with any of the
            networks it connects to. Their names belong to their owners.
          </p>
        </FoldRow>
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
  const checking = state.status === 'checking'
  const primary =
    state.status === 'ready'
      ? { label: 'Restart to update', run: () => window.atrium!.installUpdate() }
      : state.status === 'available'
        ? { label: 'Download', run: () => window.atrium!.openUpdateDownload() }
        : null
  return (
    <>
      <Row id="update" title="Updates" hint={updateText(state)}>
        <span className="sr-only" role="status" aria-live="polite">
          {updateText(state)}
        </span>
        <div className="update-actions">
          {state.status === 'downloading' ? (
            <div className="update-progress">
              <progress aria-label="Download progress" max={100} value={state.percent} />
              <span aria-hidden="true">{state.percent}%</span>
            </div>
          ) : state.status === 'installing' ? (
            <div className="update-progress">
              <span className="spinner" aria-hidden="true" />
            </div>
          ) : primary ? (
            <button
              type="button"
              className="icon-btn"
              aria-label="Check for updates"
              title="Check for updates"
              onClick={() => void window.atrium!.checkForUpdate()}
            >
              <RefreshCw size={16} aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              className="btn"
              disabled={checking}
              onClick={() => void window.atrium!.checkForUpdate()}
            >
              {checking ? (
                <span className="spinner" aria-hidden="true" />
              ) : (
                <RefreshCw size={16} aria-hidden="true" />
              )}
              Check for updates
            </button>
          )}
          {primary && 'version' in state && state.version && (
            <a className="btn" href={releaseUrl(state.version)} target="_blank" rel="noreferrer">
              What’s new
            </a>
          )}
          {primary && (
            <button
              type="button"
              className="btn primary"
              onClick={() => void primary.run().catch(() => undefined)}
            >
              {primary.label}
            </button>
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
        brief
        hint="Looks for a new version now and then and downloads it. It installs by itself when you are away for a few minutes, or when you restart or quit."
        checked={state.auto}
        onChange={(v) => void window.atrium!.setDesktopSettings({ autoUpdate: v })}
      />
      {betas !== null && (
        <Switch
          id="beta-updates"
          title="Get betas"
          brief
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

/** The browser version is updated by starting the page again. */
function WebUpdates() {
  const { status, next } = useWebUpdate()
  const [busy, setBusy] = useState(false)
  if (!ownBuild) return null
  const checking = status === 'checking'
  const text = next
    ? `The version of ${formatBuild(next.at)} is ready.`
    : checking
      ? 'Checking for updates…'
      : status === 'current'
        ? 'You have the newest version.'
        : status === 'error'
          ? 'Could not look for a new version. Check your connection and try again.'
          : 'Atrium looks for new versions by itself and starts again with them when you are away for a few minutes.'
  return (
    <Row id="update" title="Updates" hint={text}>
      <span className="sr-only" role="status" aria-live="polite">
        {text}
      </span>
      <div className="update-actions">
        {next ? (
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={() => {
              setBusy(true)
              void reloadPage()
            }}
          >
            Update now
          </button>
        ) : (
          <button
            type="button"
            className="btn"
            disabled={checking}
            onClick={() => void checkWebUpdate()}
          >
            {checking ? (
              <span className="spinner" aria-hidden="true" />
            ) : (
              <RefreshCw size={16} aria-hidden="true" />
            )}
            Check for updates
          </button>
        )}
      </div>
    </Row>
  )
}
