import { CircleCheck, CircleMinus, Plus } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { getClient } from '@/api/session'
import type { ImportedAccount } from '@/api/types'
import { NetworkBadge } from '@/components/NetworkBadge'
import { moveList, type MoveItem } from '@/lib/move'
import { networkInfo } from '@/lib/networks'
import { useStore } from '@/store'
import { Page, Pair, Step } from './AddAccount'
import { NetworkCalendar } from './calendar/NetworkCalendar'
import { Problem, tidy } from './settings-parts/connect/Steps'

const STAGES = ['Choose accounts', 'Sign in', 'Done']
const idle = { step: null, network: null, busy: false, error: null }

/** Brings all accounts of another app over: one list, then the sign-ins one after another. */
export function MoveAccounts() {
  // Set when an AI agent asked for this.
  const [asked] = useState(() => useStore.getState().agentLogin)
  const [start] = useState(() => {
    const s = useStore.getState()
    const named = (asked?.accounts ?? []).map((a) => ({ ...a, name: '' }))
    return moveList(named, s.networks, Object.values(s.accounts))
  })
  const [items, setItems] = useState<MoveItem[]>(start.items)
  const [missing, setMissing] = useState<string[]>(start.missing)
  const [at, setAt] = useState<number | null>(null)
  const connected = items.filter((i) => i.result === 'connected').length

  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      // After this page has really closed; development mounts every page twice.
      setTimeout(() => {
        if (mounted.current) return
        void useStore.getState().cancelLogin()
        if (asked) useStore.getState().endAgentLogin(asked)
      })
    }
  }, [asked])

  const finished = at !== null && at >= items.length
  useEffect(() => {
    if (!finished) return
    void useStore.getState().loadAll()
    if (asked && connected > 0)
      void useStore
        .getState()
        .answerAgent(asked, 'done')
        .catch(() => undefined)
  }, [finished, asked, connected])

  /** The next account from `from` on that still has to be done; the end of the list when none. */
  const next = (list: MoveItem[], from: number): number => {
    const i = list.findIndex((item, n) => n >= from && item.on && !item.result)
    return i < 0 ? list.length : i
  }
  const end = (result: 'connected' | 'skipped'): void => {
    if (at === null) return
    const list = items.map((item, n) => (n === at ? { ...item, result } : item))
    setItems(list)
    setAt(next(list, at + 1))
  }
  const retry = (): void => {
    const list = items.map((i) => (i.result === 'skipped' ? { ...i, result: undefined } : i))
    setItems(list)
    setAt(next(list, 0))
  }

  const current = at === null ? undefined : items[at]
  if (current) {
    const chosen = items.filter((i) => i.on)
    return (
      <SignIn
        key={current.id}
        item={current}
        position={`${chosen.indexOf(current) + 1} of ${chosen.length}`}
        onDone={() => end('connected')}
        onSkip={() => end('skipped')}
      />
    )
  }
  if (finished) return <Summary items={items} missing={missing} onRetry={retry} />
  return (
    <Choose
      items={items}
      missing={missing}
      readNow={asked?.source === 'beeper'}
      onItems={setItems}
      onFound={(found) => {
        const s = useStore.getState()
        const list = moveList(found, s.networks, Object.values(s.accounts))
        setItems((old) => [...list.items, ...old.filter((i) => i.id.startsWith('own-'))])
        setMissing(list.missing)
      }}
      onStart={() => setAt(next(items, 0))}
    />
  )
}

function Choose({
  items,
  missing,
  readNow,
  onItems,
  onFound,
  onStart,
}: {
  items: MoveItem[]
  missing: string[]
  readNow: boolean
  onItems: (items: MoveItem[]) => void
  onFound: (found: ImportedAccount[]) => void
  onStart: () => void
}) {
  const networks = useStore((s) => s.networks)
  const available = useMemo(
    () => Object.values(networks).filter((n) => n.status === 'available'),
    [networks],
  )
  const count = items.filter((i) => i.on).length
  const added = useRef(0)
  return (
    <Page stages={STAGES} stage={0} onBack={() => useStore.getState().setView('add-account')}>
      <h1>Bring your accounts over</h1>
      <p>
        Atrium makes one list and takes you through the sign-ins one by one. A sign-in cannot be
        copied from another app, so each network asks you once more. Nothing changes in the other
        app.
      </p>
      <FromBeeper readNow={readNow} onFound={onFound} />
      {items.length > 0 && (
        <ul className="move-list" aria-label="Accounts to bring over">
          {items.map((item) => (
            <li key={item.id}>
              <label>
                <input
                  type="checkbox"
                  checked={item.on}
                  onChange={(e) =>
                    onItems(
                      items.map((i) => (i.id === item.id ? { ...i, on: e.target.checked } : i)),
                    )
                  }
                />
                <NetworkBadge id={item.network} size={24} />
                <b>{networkInfo(networks, item.network).name}</b>
                <span className="truncate">
                  {item.known ? 'Already in Atrium' : (item.label ?? '')}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {missing.length > 0 && <p className="fine">Not in Atrium yet: {missing.join(', ')}.</p>}
      <h2 className="section-label">
        {items.length > 0 ? 'Add more' : 'Another app? Choose what you use'}
      </h2>
      <div className="move-add">
        {available.map((n) => (
          <button
            key={n.id}
            type="button"
            className="btn"
            onClick={() =>
              onItems([
                ...items,
                { id: `own-${(added.current += 1)}`, network: n.id, on: true, known: false },
              ])
            }
          >
            <Plus size={14} aria-hidden="true" /> {n.name}
          </button>
        ))}
      </div>
      <button type="button" className="btn primary" disabled={count === 0} onClick={onStart}>
        {count === 0
          ? 'Choose an account'
          : `Start with ${count} ${count === 1 ? 'account' : 'accounts'}`}
      </button>
    </Page>
  )
}

/** Asks Beeper on this computer for its list of accounts. The person approves that in Beeper. */
function FromBeeper({
  readNow,
  onFound,
}: {
  readNow: boolean
  onFound: (found: ImportedAccount[]) => void
}) {
  const [state, setState] = useState<'idle' | 'waiting' | 'done'>('idle')
  const [error, setError] = useState<string | null>(null)
  const stop = useRef<AbortController | null>(null)
  useEffect(() => () => stop.current?.abort(), [])

  const read = async (): Promise<void> => {
    stop.current?.abort()
    const controller = new AbortController()
    stop.current = controller
    const { signal } = controller
    setState('waiting')
    setError(null)
    let id: string | null = null
    try {
      const run = await getClient().startBeeperImport()
      id = run.id
      if (!signal.aborted) window.open(run.url, '_blank', 'noopener')
      while (!signal.aborted) {
        const answer = await getClient().waitBeeperImport(id, signal)
        if (!answer.ready) continue
        if (signal.aborted) return
        onFound(answer.accounts ?? [])
        setState('done')
        return
      }
    } catch (e) {
      if (signal.aborted) return
      setError(e instanceof Error ? e.message : 'Could not read the accounts. Try again.')
      setState('idle')
    } finally {
      if (id && signal.aborted)
        void getClient()
          .cancelBeeperImport(id)
          .catch(() => undefined)
    }
  }
  const cancel = (): void => {
    stop.current?.abort()
    setState('idle')
  }

  // The agent asked for Beeper and the person agreed to that already.
  const readRef = useRef(read)
  useEffect(() => {
    if (!readNow) return
    const timer = setTimeout(() => void readRef.current())
    return () => clearTimeout(timer)
  }, [readNow])

  if (state === 'waiting')
    return (
      <>
        <span className="waiting">
          <span className="spinner" role="status" aria-label="Waiting for Beeper" /> Approve Atrium
          in the page that opened. It only reads your list of accounts.
        </span>
        <button type="button" className="link-btn fine" onClick={cancel}>
          Cancel
        </button>
      </>
    )
  return (
    <>
      <button type="button" className="btn" onClick={() => void read()}>
        {state === 'done' ? 'Read Beeper again' : 'Read my accounts from Beeper'}
      </button>
      {error && <Problem text={error} />}
    </>
  )
}

function SignIn({
  item,
  position,
  onDone,
  onSkip,
}: {
  item: MoveItem
  position: string
  onDone: () => void
  onSkip: () => void
}) {
  const networks = useStore((s) => s.networks)
  const info = networkInfo(networks, item.network)
  const flows = networks[item.network]?.login_flows
  const step = useStore((s) => s.login.step)
  const [flow, setFlow] = useState(flows?.[0]?.id)

  const begin = (id: string | undefined): void => {
    if (!id) return
    setFlow(id)
    const { cancelLogin, startLogin } = useStore.getState()
    void cancelLogin().then(() => startLogin(item.network, id))
  }
  const beginRef = useRef(begin)
  useEffect(() => {
    // Not twice when development mounts the page twice.
    const timer = setTimeout(() => beginRef.current(flows?.[0]?.id))
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per account
  }, [])

  const complete = step?.type === 'complete'
  const doneRef = useRef(onDone)
  useEffect(() => {
    if (!complete) return
    // Not cancelLogin: this one has succeeded.
    useStore.setState({ login: idle })
    doneRef.current()
  }, [complete])

  const skip = (): void => {
    void useStore.getState().cancelLogin()
    onSkip()
  }
  const others = flows?.filter((f) => f.id !== flow) ?? []
  return (
    <Page stages={STAGES} stage={1}>
      <span className="fine">{position}</span>
      <div className="connect-card">
        <Pair network={item.network} done={complete} />
        <h1>Connect {info.name}</h1>
        {item.label && <p className="fine">{item.label}</p>}
        {!complete && (
          <Step
            name={info.name}
            network={item.network}
            onBack={skip}
            onRestart={() => begin(flow)}
            backLabel="Skip this account"
          />
        )}
      </div>
      {others.length > 0 && (
        <div className="move-add">
          {others.map((f) => (
            <button key={f.id} type="button" className="btn" onClick={() => begin(f.id)}>
              Use {tidy(f.name)} instead
            </button>
          ))}
        </div>
      )}
    </Page>
  )
}

function Summary({
  items,
  missing,
  onRetry,
}: {
  items: MoveItem[]
  missing: string[]
  onRetry: () => void
}) {
  const networks = useStore((s) => s.networks)
  const done = items.filter((i) => i.result)
  const connected = done.filter((i) => i.result === 'connected').length
  const skipped = done.length - connected
  const accounts = useStore((s) => s.accounts)
  const added = new Set(done.filter((i) => i.result === 'connected').map((i) => i.network))
  return (
    <Page stages={STAGES} stage={2}>
      <h1>
        {connected === 0
          ? 'No accounts connected'
          : `${connected} ${connected === 1 ? 'account' : 'accounts'} connected`}
      </h1>
      {connected > 0 && (
        <p>
          Your chats are being loaded now. How far back they go depends on what each network sends.
        </p>
      )}
      <ul className="move-list" aria-label="Result">
        {done.map((item) => (
          <li key={item.id}>
            <NetworkBadge id={item.network} size={24} />
            <b>{networkInfo(networks, item.network).name}</b>
            <span className="truncate">{item.label ?? ''}</span>
            {item.result === 'connected' ? (
              <CircleCheck size={18} color="var(--ok)" aria-label="Connected" />
            ) : (
              <CircleMinus size={18} color="var(--muted)" aria-label="Skipped" />
            )}
          </li>
        ))}
      </ul>
      {missing.length > 0 && <p className="fine">Not in Atrium yet: {missing.join(', ')}.</p>}
      {Object.values(accounts)
        .filter((a) => added.has(a.network))
        .map((a) => (
          <NetworkCalendar key={a.id} accountId={a.id} />
        ))}
      <div className="connect-actions">
        <button
          type="button"
          className="btn primary"
          autoFocus
          onClick={() => useStore.getState().setView('inbox')}
        >
          Open inbox
        </button>
        {skipped > 0 && (
          <button type="button" className="btn" onClick={onRetry}>
            Try the skipped ones again
          </button>
        )}
      </div>
    </Page>
  )
}
