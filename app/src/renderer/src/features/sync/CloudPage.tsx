import { Check, CircleAlert, Laptop, Server } from 'lucide-react'
import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import type { SyncSource, SyncStatus } from '@/api/types'
import { LoadFailed } from '@/components/LoadFailed'
import { later } from '@/lib/later'
import { useStore } from '@/store'
import { Group, Row, Switch } from '../settings-parts/kit'
import { CloudSettings } from './Cloud'
import { syncError } from './forms'
import { MoveAccounts } from './Move'
import { serverName } from './server'
import { SyncNotReady } from './SyncNotReady'
import { BOTH_LABEL } from './both'
import { refreshSyncStatus, useSyncStatus } from './syncState'

const WebCloud =
  import.meta.env.VITE_ATRIUM_WEB === true
    ? later(() => import('@/web/WebAccount').then((m) => m.WebCloud), LoadFailed)
    : null

/** Settings page "Cloud and browser": where the chats run, and where else they can be opened. */
export function CloudPage() {
  return WebCloud ? <WebCloud /> : <ComputerCloud />
}

function ComputerCloud() {
  const status = useSyncStatus()
  if (!status) return <SyncNotReady />
  if (!status.signed_in)
    return (
      <Group>
        <Row
          title="Sign in first"
          hint="The cloud, the browser and your other computers work with your Atrium account."
        >
          <button
            className="btn primary"
            type="button"
            onClick={() => useStore.getState().openSettings('sync')}
          >
            Sign in
          </button>
        </Row>
      </Group>
    )
  return (
    <>
      <CloudSettings
        load={() => getClient().syncCloud()}
        change={(on) => getClient().syncSetCloud(on)}
        lock={(locked) => getClient().syncLockCloud(locked)}
      />
      <MoveAccounts />
      <WhereFrom status={status} />
      <InTheBrowser status={status} />
    </>
  )
}

/**
 * Chooses between the chats of this computer, those of another computer that is on, and those of an
 * always-on Atrium. With one of the others every computer shows the same accounts.
 */
function WhereFrom({ status }: { status: SyncStatus }) {
  const [found, setFound] = useState<SyncSource[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const follow = status.follow
  useEffect(() => {
    let alive = true
    const load = (): void => {
      getClient()
        .syncSources()
        .then((list) => alive && setFound(list))
        .catch(() => undefined)
    }
    load()
    const t = setInterval(load, 10_000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [])
  const list: SyncSource[] =
    follow && !found.some((s) => s.id === follow.id) ? [follow, ...found] : found
  const use = (id: string, here = true): void => {
    setBusy(true)
    setError(null)
    useStore.getState().flushHeld() // a message that waits for Undo belongs to the chats of now
    getClient()
      .syncSetSource(id, here)
      .catch((e: unknown) => {
        setError(syncError(e))
        setBusy(false)
      })
  }
  const choice = (id: string): React.ReactNode =>
    (follow?.id ?? '') === id ? (
      <span className="srow-actions sync-in-use">
        <Check size={14} aria-hidden="true" /> In use
      </span>
    ) : (
      <div className="srow-actions">
        <button className="btn" type="button" disabled={busy} onClick={() => use(id)}>
          Show these chats
        </button>
      </div>
    )
  return (
    <Group title="Which chats this app shows">
      <div className="srow account">
        <Laptop size={20} aria-hidden="true" />
        <div className="srow-text">
          <b>This computer</b>
          <span>The networks that are connected here. Messages stay on this computer.</span>
        </div>
        {choice('')}
      </div>
      {list.map((s) => (
        <div className="srow account" key={s.id}>
          {s.always_on ? (
            <Server size={20} aria-hidden="true" />
          ) : (
            <Laptop size={20} aria-hidden="true" />
          )}
          <div className="srow-text">
            <b>{s.name}</b>
            <span>
              {!found.some((f) => f.id === s.id)
                ? 'It cannot be reached right now.'
                : s.always_on
                  ? 'The same accounts and chats on all your computers and in the browser. Networks are connected and messages are kept on that server; whoever manages it can read them.'
                  : 'The same accounts and chats as on that computer, while it is on with Atrium running. End-to-end encrypted: the server only passes them on and cannot read them.'}
            </span>
          </div>
          {choice(s.id)}
        </div>
      ))}
      {follow && (
        <Switch
          id="show-both"
          title={BOTH_LABEL}
          hint="Puts the networks that are only connected here, such as Snapchat, in one list with the other chats. They work while this computer is on."
          checked={follow.here ?? false}
          disabled={busy}
          onChange={(on) => use(follow.id, on)}
        />
      )}
      {list.length === 0 && (
        <Row
          title="Show the chats of another computer"
          hint="On that computer, turn on “Open this computer elsewhere” in Settings, Cloud and browser. It then shows up here while it is on."
        />
      )}
      {error && (
        <p className="sproblem" role="alert">
          <CircleAlert size={14} aria-hidden="true" /> {error}
        </p>
      )}
    </Group>
  )
}

/** Lets browsers and other computers that are signed in to the account use this computer. Off until asked for. */
function InTheBrowser({ status }: { status: SyncStatus }) {
  const [error, setError] = useState<string | null>(null)
  const clients = status.web_clients ?? 0
  const state =
    status.web_state === 'unsupported'
      ? 'This sync server does not have Atrium in the browser yet.'
      : status.web_state !== 'online'
        ? 'Connecting…'
        : clients === 0
          ? 'Ready. Nothing is connected right now.'
          : clients === 1
            ? '1 browser or computer is connected right now.'
            : `${clients} browsers or computers are connected right now.`
  return (
    <Group title="In the browser and on your other computers">
      <Switch
        id="web-access"
        title="Open this computer elsewhere"
        brief
        hint="Read and answer the chats of this computer in any browser and in Atrium on your other computers, after signing in to this account. This computer has to be on, with Atrium running. The sync server passes everything on encrypted."
        checked={status.web_access ?? false}
        onChange={(v) => {
          setError(null)
          getClient()
            .syncOptions({ web_access: v })
            .then(() => refreshSyncStatus())
            .catch((e: unknown) => setError(syncError(e)))
        }}
      />
      {status.web_access && status.web_mail !== undefined && (
        <Switch
          id="web-mail"
          title="Mail in the browser too"
          hint="Read and send the mail of this computer in every browser that is signed in to this account. Whoever gets into such a browser can then read your mail as well, with the codes and links that reset passwords."
          checked={status.web_mail}
          onChange={(v) => {
            setError(null)
            getClient()
              .syncOptions({ web_mail: v })
              .then(() => refreshSyncStatus())
              .catch((e: unknown) => setError(syncError(e)))
          }}
        />
      )}
      {status.web_access && (
        <Row title={state}>
          {status.web_state === 'online' && (
            <a className="btn" href={status.server} target="_blank" rel="noreferrer">
              Open {serverName(status.server ?? '')}
            </a>
          )}
        </Row>
      )}
      {error && (
        <p className="sproblem" role="alert">
          <CircleAlert size={14} aria-hidden="true" /> {error}
        </p>
      )}
    </Group>
  )
}
