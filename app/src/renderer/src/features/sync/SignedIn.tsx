import { Check, CircleAlert, Laptop, Plus, RefreshCw, Server } from 'lucide-react'
import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import { ApiError } from '@/api/client'
import type {
  SyncApproval,
  SyncDevice,
  SyncNetwork,
  SyncSource,
  SyncStatus,
  SyncWarning,
} from '@/api/types'
import { NetworkBadge } from '@/components/NetworkBadge'
import { useNow } from '@/hooks/useNow'
import { networkInfo } from '@/lib/networks'
import { useStore } from '@/store'
import { Group, Row, Switch } from '../settings-parts/kit'
import {
  ChangePasswordDialog,
  DeleteAccountDialog,
  NewKeyDialog,
  RevokeDialog,
  SignOutDialog,
} from './AccountDialogs'
import { CloudSettings } from './Cloud'
import { EmailFlow } from './EmailFlow'
import { syncError } from './forms'
import { MailPasswords, MailSignInRow } from './MailSync'
import { MoveAccounts } from './Move'
import { serverName } from './server'
import { refreshSyncStatus, syncStatus } from './syncState'

const MINUTE = 60_000

/** "just now", "5 minutes ago", "2 hours ago", or the date. */
function ago(ts: number, now: number): string {
  const d = now - ts
  if (d < MINUTE) return 'just now'
  if (d < 60 * MINUTE) return `${Math.floor(d / MINUTE)} min ago`
  if (d < 24 * 60 * MINUTE) return `${Math.floor(d / (60 * MINUTE))} h ago`
  return new Date(ts).toLocaleDateString()
}

function statusLine(s: SyncStatus, now: number): { text: string; hint: string; tone?: 'warn' } {
  const again = s.method === 'infaris' ? 'Sign in again' : 'Enter your password once'
  const last = s.last_sync ? `Last synced ${ago(s.last_sync, now)}.` : 'Not synced yet.'
  switch (s.state) {
    case 'syncing':
      return { text: 'Syncing…', hint: last }
    case 'up_to_date':
      return { text: 'Up to date', hint: last }
    case 'offline':
      return {
        text: 'Offline',
        hint: `Your changes are safe on this computer and go out when the sync server is reachable.${
          s.pending > 0 ? ` ${s.pending} waiting.` : ''
        }`,
        tone: 'warn',
      }
    case 'needs_login':
      return {
        text: again,
        hint: 'This computer was signed out of your Atrium account. Nothing is lost.',
        tone: 'warn',
      }
    case 'needs_key':
      return {
        text: again,
        hint: 'The key of your account changed. Until you do, nothing is changed or sent from this computer.',
        tone: 'warn',
      }
    case 'error':
      // A warning below says what is wrong and what to do: do not say it twice.
      if (s.warning)
        return { text: 'Syncing is paused', hint: 'Read the notice below.', tone: 'warn' }
      return {
        text: 'Something went wrong',
        hint: s.error ?? 'Try again in a moment.',
        tone: 'warn',
      }
    default:
      return { text: 'Not signed in', hint: '' }
  }
}

interface Props {
  status: SyncStatus
  onRecoveryKey: (key: string, intro: string) => void
}

export function SignedIn({ status, onRecoveryKey }: Props) {
  const [dialog, setDialog] = useState<'password' | 'out' | 'delete' | 'newkey' | null>(null)
  const now = useNow()
  const passwordless = status.method === 'infaris'
  const line = statusLine(status, now)
  const [busy, setBusy] = useState(false)

  const syncNow = (): void => {
    setBusy(true)
    void getClient()
      .syncNow()
      .finally(() => {
        void refreshSyncStatus()
        setBusy(false)
      })
  }

  return (
    <>
      <Group title="Account">
        <Row
          title={status.user ?? 'Signed in'}
          hint={
            <>
              This is your Atrium account for sync, on <code>{status.server}</code>. It is separate
              from your network accounts.
            </>
          }
        />
        <Row title={line.text} hint={<span className={line.tone}>{line.hint}</span>}>
          <button
            className="btn"
            type="button"
            disabled={busy || status.state === 'syncing'}
            onClick={syncNow}
          >
            <RefreshCw size={14} aria-hidden="true" /> Sync now
          </button>
        </Row>
        {(status.state === 'needs_login' || status.state === 'needs_key') &&
          (passwordless ? (
            <div className="srow stacked">
              <EmailFlow server={status.server ?? ''} address={status.user} />
            </div>
          ) : (
            <ReloginRow onDone={() => void refreshSyncStatus()} />
          ))}
        {status.warning && <WarningRow warning={status.warning} />}
        {status.rekey_advised && (
          <Row
            title="A computer you signed out still has your old key"
            hint="Replace the key so that it can read nothing new."
          >
            <button className="btn primary" type="button" onClick={() => setDialog('newkey')}>
              Replace the key
            </button>
          </Row>
        )}
        {status.server_restored_at ? (
          <Row
            title="The server went back to an older copy"
            hint="Your computers sent it what it was missing. Nothing was lost."
          />
        ) : null}
        {status.reset_cancelled_at ? (
          <Row
            title="A start over was cancelled"
            hint={`Someone asked to clear this account's server data, and signing in here cancelled it. If that was not you, ${
              passwordless ? 'check who can read your email' : 'change your password'
            }.`}
          />
        ) : null}
      </Group>

      <Approvals />

      {!status.recovery_confirmed && (
        <Group title="Recovery key">
          <Row
            title="You have not saved a recovery key yet"
            hint="It is the way back in when no other computer is signed in. Making a new key keeps all your data and networks."
          >
            <button className="btn primary" type="button" onClick={() => setDialog('newkey')}>
              Save a recovery key
            </button>
          </Row>
        </Group>
      )}

      <Group title="What syncs">
        <Row
          title="Synced"
          hint="Settings, labels, merged contacts, your own chat names, pins, mutes, snoozes, archive, low priority, reminders, scheduled messages, snippets, bookmarks, drafts (text only), your mailboxes with their names, colours and order, and the list of networks you use."
        />
        <Row
          title="Not synced"
          hint="Network sign-ins and their keys, message history, mail and attachments. Each computer connects its networks itself, and history comes from the networks, so it can differ per computer. You can move accounts to an Atrium that is always on, but only when you ask for it."
        />
        <Row
          title="Mailboxes in their own web page"
          hint="Outlook and other web mailboxes show up on every computer, but you sign in on each one yourself: the organisation behind the mailbox decides that per computer."
        />
        <MailPasswords status={status} />
        <Switch
          title="Sync computer-specific settings"
          hint="Text size, compact view, panel layout, hotkeys and quiet hours. Off by default, because screens and keyboards differ."
          checked={status.device_settings}
          onChange={(v) => {
            void getClient()
              .syncOptions({ device_settings: v })
              .then(() => refreshSyncStatus())
          }}
        />
      </Group>

      <CloudSettings
        load={() => getClient().syncCloud()}
        change={(on) => getClient().syncSetCloud(on)}
        lock={(locked) => getClient().syncLockCloud(locked)}
      />
      <MoveAccounts />
      <WhereFrom status={status} />
      <InTheBrowser status={status} />
      {!status.follow && <Networks status={status} />}
      <Devices passwordless={passwordless} onRecoveryKey={onRecoveryKey} />

      <Group title="Security">
        {!passwordless && (
          <Row title="Password" hint="Changing it never touches your network accounts.">
            <button className="btn" type="button" onClick={() => setDialog('password')}>
              Change password
            </button>
          </Row>
        )}
        <Row
          title="Recovery key"
          hint={
            status.recovery_confirmed
              ? 'Saved. Make a new one at any time: it also replaces the key that protects your data, so the old recovery key and any older copy stop working.'
              : 'Make one and save it.'
          }
        >
          <button className="btn" type="button" onClick={() => setDialog('newkey')}>
            Make a new key
          </button>
        </Row>
        <Row
          title="If everything is lost"
          hint={`If you lose ${
            passwordless ? '' : 'your password, '
          }your recovery key and every signed-in computer, nobody can recover your synced data.`}
        />
      </Group>

      <Group title="Leave">
        <Row
          title="Sign out"
          hint="Stops syncing on this computer. You choose what happens to your networks."
        >
          <button className="btn" type="button" onClick={() => setDialog('out')}>
            Sign out…
          </button>
        </Row>
        <Row
          title="Delete account"
          hint="Removes your Atrium account and its synced data from the server. Network accounts are never touched."
        >
          <button className="btn danger" type="button" onClick={() => setDialog('delete')}>
            Delete account…
          </button>
        </Row>
      </Group>

      {dialog === 'password' && (
        <ChangePasswordDialog onClose={() => setDialog(null)} onRecoveryKey={onRecoveryKey} />
      )}
      {dialog === 'newkey' && (
        <NewKeyDialog
          advised={status.rekey_advised}
          passwordless={passwordless}
          onClose={() => setDialog(null)}
          onRecoveryKey={onRecoveryKey}
        />
      )}
      {dialog === 'out' && <SignOutDialog onClose={() => setDialog(null)} />}
      {dialog === 'delete' && (
        <DeleteAccountDialog user={status.user ?? ''} onClose={() => setDialog(null)} />
      )}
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
  const use = (id: string): void => {
    setBusy(true)
    setError(null)
    useStore.getState().flushHeld() // a message that waits for Undo belongs to the chats of now
    getClient()
      .syncSetSource(id)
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
      {list.length === 0 && (
        <Row
          title="Show the chats of another computer"
          hint="On that computer, turn on “Open this computer elsewhere” in Settings, Account and sync. It then shows up here while it is on."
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

function ReloginRow({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = (e: React.FormEvent): void => {
    e.preventDefault()
    if (!password) return
    setBusy(true)
    setError(null)
    getClient()
      .syncRelogin(password)
      .then(onDone)
      .catch((err: unknown) => setError(syncError(err)))
      .finally(() => setBusy(false))
  }
  return (
    <form className="srow stacked" onSubmit={submit}>
      <label className="sync-field">
        <span>Password</span>
        <input
          className="input"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
        />
      </label>
      {error && (
        <p className="sproblem" role="alert">
          <CircleAlert size={14} aria-hidden="true" /> {error}
        </p>
      )}
      <button className="btn primary" type="submit" disabled={busy || !password}>
        Continue
      </button>
    </form>
  )
}

/** Computers asking to be let in. Shown only while there is one. */
function Approvals() {
  const [list, setList] = useState<SyncApproval[]>([])
  const [error, setError] = useState<string | null>(null)
  const [codes, setCodes] = useState<Record<string, string>>({})
  useEffect(() => {
    let alive = true
    const load = (): void => {
      if (syncStatus()?.state === 'needs_login') return
      getClient()
        .syncApprovals()
        .then((l) => alive && setList(l))
        .catch(() => undefined)
    }
    load()
    const t = setInterval(load, 2500)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [])
  if (list.length === 0) return null
  const approve = (id: string): void => {
    setError(null)
    getClient()
      .syncApprove(id, codes[id] ?? '')
      .then(() => setList((l) => l.filter((a) => a.id !== id)))
      .catch((e: unknown) => {
        setError(syncError(e))
        if (e instanceof ApiError && e.code === 'sync_too_many_codes') {
          setList((l) => l.filter((a) => a.id !== id))
        }
        setCodes((c) => ({ ...c, [id]: '' }))
      })
  }
  const deny = (id: string): void => {
    setError(null)
    getClient()
      .syncDeny(id)
      .then(() => setList((l) => l.filter((a) => a.id !== id)))
      .catch((e: unknown) => setError(syncError(e)))
  }
  return (
    <Group title="A computer wants to sign in">
      {list.map((a) => (
        <form
          className="srow stacked sync-approval"
          key={a.id}
          onSubmit={(e) => {
            e.preventDefault()
            if (a.ready && (codes[a.id] ?? '').replace(/\D/g, '').length === 6) approve(a.id)
          }}
        >
          <div className="srow-text">
            <b>{a.label || 'A computer'} is asking to join your account</b>
            {a.ready ? (
              <span>
                Type the 6-digit code that the other computer shows. Approve only if you started
                this yourself.
              </span>
            ) : (
              <span>Waiting for that computer to show its code…</span>
            )}
          </div>
          {a.ready && (
            <label className="sync-field">
              <span>Code from the other computer</span>
              <input
                className="input sync-code-input"
                inputMode="numeric"
                autoComplete="off"
                placeholder="000 000"
                maxLength={7}
                value={codes[a.id] ?? ''}
                onChange={(e) => setCodes((c) => ({ ...c, [a.id]: e.target.value }))}
              />
            </label>
          )}
          <div className="sync-actions">
            <button
              className="btn primary"
              type="submit"
              disabled={!a.ready || (codes[a.id] ?? '').replace(/\D/g, '').length !== 6}
            >
              <Check size={14} aria-hidden="true" /> Approve
            </button>
            <button className="btn" type="button" onClick={() => deny(a.id)}>
              Deny
            </button>
          </div>
        </form>
      ))}
      {error && (
        <p className="sproblem" role="alert">
          <CircleAlert size={14} aria-hidden="true" /> {error}
        </p>
      )}
    </Group>
  )
}

/** The server showed older data than this computer saw: syncing waits for the person. */
function WarningRow({ warning }: { warning: SyncWarning }) {
  const [busy, setBusy] = useState(false)
  const title =
    warning.kind === 'rollback'
      ? 'The server shows older data than before'
      : 'The server sent older versions of some items'
  return (
    <Row title={title} hint={<span className="warn">{warning.message}</span>}>
      <button
        className="btn"
        type="button"
        disabled={busy}
        onClick={() => {
          setBusy(true)
          void getClient()
            .syncAcceptWarning()
            .finally(() => {
              void refreshSyncStatus()
              setBusy(false)
            })
        }}
      >
        Keep syncing anyway
      </button>
    </Row>
  )
}

function connect(n: SyncNetwork): void {
  const state = useStore.getState()
  state.setView('add-account')
  const info = state.networks[n.network]
  const only = info && info.login_flows.length === 1 ? info.login_flows[0] : undefined
  if (only) void state.startLogin(n.network, only.id)
}

function Networks({ status }: { status: SyncStatus }) {
  const networks = useStore((s) => s.networks)
  const todo = status.connect_here
  const boxes = status.mail_sign_in ?? []
  const left = todo.length + boxes.length
  const skipped = status.connect_skipped
  const setSkipped = (v: boolean): void => {
    void getClient()
      .syncOptions({ connect_skipped: v })
      .then(() => refreshSyncStatus())
  }
  return (
    <>
      {left > 0 && !skipped && (
        <Group title="Connect these on this computer too">
          {todo.map((n) => (
            <NetworkRow
              key={n.key}
              n={n}
              action={
                <button className="btn primary" type="button" onClick={() => connect(n)}>
                  <Plus size={14} aria-hidden="true" /> Connect
                </button>
              }
              networks={networks}
            />
          ))}
          {boxes.map((b) => (
            <MailSignInRow key={b.id} box={b} />
          ))}
          <Row
            title="Why this step?"
            hint="Network sign-ins never leave a computer, so each one links its networks itself. Message history comes from the networks, per computer, and what you get differs per network: some send history to a new computer, some only send new messages."
          >
            <button className="btn" type="button" onClick={() => setSkipped(true)}>
              Skip for now
            </button>
          </Row>
        </Group>
      )}
      {left > 0 && skipped && (
        <Group title="Connect these on this computer too">
          <Row
            title={
              left === 1
                ? '1 network or mailbox is not connected here'
                : `${left} networks and mailboxes are not connected here`
            }
            hint="You skipped this. You can come back to it whenever you like."
          >
            <button className="btn" type="button" onClick={() => setSkipped(false)}>
              Show the list
            </button>
          </Row>
        </Group>
      )}
      {status.networks_known === false && status.networks.length === 0 && (
        <Group title="Your networks, and where they are connected">
          <Row title="Looking for your networks…" hint="This takes a moment after signing in." />
        </Group>
      )}
      {status.networks.length > 0 && (
        <Group title="Your networks, and where they are connected">
          {status.networks.map((n) => (
            <NetworkRow key={n.key} n={n} networks={networks} />
          ))}
        </Group>
      )}
    </>
  )
}

function NetworkRow({
  n,
  action,
  networks,
}: {
  n: SyncNetwork
  action?: React.ReactNode
  networks: ReturnType<typeof useStore.getState>['networks']
}) {
  const info = networkInfo(networks, n.network)
  const where = connectedOn(n.devices)

  return (
    <div className="srow account">
      <NetworkBadge id={n.network} size={28} />
      <div className="srow-text">
        <b>
          {n.name || info.name}
          {n.handle ? ` (${n.handle})` : ''}
        </b>
        <span>{where}</span>
      </div>
      {action && <div className="srow-actions">{action}</div>}
    </div>
  )
}

function Devices({
  passwordless,
  onRecoveryKey,
}: {
  passwordless: boolean
  onRecoveryKey: Props['onRecoveryKey']
}) {
  const [list, setList] = useState<SyncDevice[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const now = useNow()
  const load = (): void => {
    getClient()
      .syncDevices()
      .then(setList)
      .catch((e: unknown) => setError(syncError(e)))
  }
  useEffect(() => {
    load()
    // A computer that was just approved should show up without leaving the page.
    const t = setInterval(load, 8000)
    return () => clearInterval(t)
  }, [])
  const [asking, setAsking] = useState<SyncDevice | null>(null)
  return (
    <Group title="Your computers">
      {list?.map((d) => (
        <div className="srow account" key={d.id}>
          <Laptop size={20} aria-hidden="true" />
          <div className="srow-text">
            <b>
              {d.name || 'Computer'}
              {d.current ? ' (this one)' : ''}
            </b>
            <span>
              {d.os ? `${d.os}. ` : ''}Last seen {d.current ? 'now' : ago(d.last_seen, now)}.
            </span>
          </div>
          {!d.current && (
            <div className="srow-actions">
              <button className="btn" type="button" onClick={() => setAsking(d)}>
                Sign out
              </button>
            </div>
          )}
        </div>
      ))}
      {asking && (
        <RevokeDialog
          device={asking}
          passwordless={passwordless}
          onClose={() => setAsking(null)}
          onDone={load}
          onRecoveryKey={onRecoveryKey}
        />
      )}
      {list === null && !error && <Row title="Loading…" />}
      {error && (
        <p className="sproblem" role="alert">
          <CircleAlert size={14} aria-hidden="true" /> {error}
        </p>
      )}
    </Group>
  )
}

/** "Connected on this computer and Laptop", from the names the core lists. */
function connectedOn(devices: string[]): string {
  const here = devices.includes('This computer')
  const others = devices.filter((d) => d !== 'This computer')
  if (here && others.length === 0) return 'Connected on this computer'
  if (here) return `Connected on this computer and ${others.join(', ')}`
  if (others.length > 0) return `Connected on ${others.join(', ')}`
  return 'Not connected on any computer right now'
}
