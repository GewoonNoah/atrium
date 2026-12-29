import { ArrowLeft, Check } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Network } from '@/api/types'
import { Logo } from '@/components/Logo'
import { NetworkBadge } from '@/components/NetworkBadge'
import { friendlyError } from '@/lib/loginError'
import { networkInfo } from '@/lib/networks'
import { ROBOT_FLOW } from '@/lib/robotCheck'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { LookAround } from './Sample'
import { ConnectHere } from './coder/ConnectHere'
import { SyncWelcome } from './sync'
import { BOTH_LABEL, toggleBoth, useBoth } from './sync/both'
import {
  CookieLogin,
  Display,
  Done,
  Fields,
  OLD_MESSAGES_FLOW,
  Problem,
  Restored,
  tidy,
} from './settings-parts/connect/Steps'

const STAGES = ['Choose a network', 'Sign in', 'Done']

export function AddAccount() {
  const login = useStore((s) => s.login)
  const networks = useStore((s) => s.networks)
  const accounts = useStore((s) => s.accounts)
  const first = Object.keys(accounts).length === 0
  // Set when an AI agent asked for this account: start on that network.
  const [asked] = useState(() => useStore.getState().agentLogin)
  const signInTo = useStore((s) => s.signInTo)
  const signInAside = useStore((s) => s.signInAside)
  const start = asked?.network ?? signInTo
  const [choosing, setChoosing] = useState<Network | null>(start ? (networks[start] ?? null) : null)
  const flow = useRef<{ network: string; flowId: string; aside?: boolean } | null>(null)
  const { startLogin, cancelLogin } = useStore.getState()

  // Leaving the page half way must not leave a login running in the core. One that only has to
  // finish goes on, and is on this page again when the person comes back.
  useEffect(() => {
    useStore.getState().returnToLogin()
    return () => void useStore.getState().leaveLogin()
  }, [])

  const begin = (network: string, flowId: string): void => {
    flow.current = { network, flowId, aside: signInAside }
    void startLogin(network, flowId, undefined, signInAside)
  }
  const mounted = useRef(false)
  useEffect(() => {
    if (!asked) return
    mounted.current = true
    const flows = useStore.getState().networks[asked.network]?.login_flows ?? []
    const only = asked.flow_id ?? (flows.length === 1 ? flows[0]?.id : undefined)
    const timer = setTimeout(() => {
      if (only && !useStore.getState().login.network) begin(asked.network, only)
    })
    return () => {
      clearTimeout(timer)
      mounted.current = false
      // After this page has really closed; development mounts every page twice.
      setTimeout(() => {
        const { login, endAgentLogin } = useStore.getState()
        if (!mounted.current && !login.away) endAgentLogin(asked)
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the page opens
  }, [asked])

  const added = login.step?.type === 'complete' ? login.step.complete?.account_id : undefined
  useEffect(() => {
    if (!asked || !added || login.network !== asked.network) return
    void useStore
      .getState()
      .answerAgent(asked, 'done', added)
      .catch(() => undefined)
  }, [asked, added, login.network])

  const restart = (): void => {
    const { network, extra } = useStore.getState().login
    const f = flow.current
    if (network && extra)
      void cancelLogin().then(() => startLogin(network, extra.flowId, extra.accountId))
    else if (f) void cancelLogin().then(() => startLogin(f.network, f.flowId, undefined, f.aside))
  }
  const pick = (network: Network): void => {
    const only = network.login_flows.length === 1 ? network.login_flows[0] : undefined
    if (only) begin(network.id, only.id)
    else setChoosing(network)
  }
  const back = (): void => {
    flow.current = null
    if (login.extra?.flowId === OLD_MESSAGES_FLOW) useStore.getState().openSettings('accounts')
    if (login.extra?.flowId === ROBOT_FLOW) useStore.getState().setView('inbox')
    void cancelLogin()
  }

  if (login.network) {
    const info = networkInfo(networks, login.network)
    const done = login.step?.type === 'complete'
    return (
      <Page stage={done ? 2 : 1} onBack={done ? undefined : back}>
        <div className="connect-card">
          <Pair network={info.id} done={done} />
          <h1>
            {login.extra?.flowId === ROBOT_FLOW
              ? 'You are not a robot'
              : login.extra
                ? 'Old encrypted messages'
                : done
                  ? `${info.name} is connected`
                  : `Connect ${info.name}`}
          </h1>
          <Step name={info.name} network={info.id} onBack={back} onRestart={restart} />
        </div>
      </Page>
    )
  }

  if (choosing) {
    return (
      <Page stage={0} onBack={() => setChoosing(null)}>
        <div className="connect-card">
          <Pair network={choosing.id} />
          <h1>Connect {choosing.name}</h1>
          <p>How would you like to sign in?</p>
          <div className="flows">
            {choosing.login_flows.map((f, i) => (
              <button key={f.id} onClick={() => begin(choosing.id, f.id)}>
                <b>
                  {tidy(f.name)}
                  {i === 0 && <em>Recommended</em>}
                </b>
                <span>{tidy(f.description)}</span>
              </button>
            ))}
          </div>
        </div>
      </Page>
    )
  }

  return (
    <Overview
      first={first}
      onPick={pick}
      counts={Object.values(accounts).reduce<Record<string, number>>((n, a) => {
        n[a.network] = (n[a.network] ?? 0) + 1
        return n
      }, {})}
    />
  )
}

function Overview({
  first,
  counts,
  onPick,
}: {
  first: boolean
  counts: Record<string, number>
  onPick: (n: Network) => void
}) {
  const networks = useStore((s) => s.networks)
  const hosted = useStore((s) => s.health?.always_on)
  const list = useMemo(() => Object.values(networks), [networks])
  const both = useBoth()
  const available = list.filter((n) => n.status === 'available')
  const planned = list.filter((n) => n.status === 'planned')
  return (
    <Page stage={0} onBack={first ? undefined : () => useStore.getState().setView('inbox')}>
      {first && <Logo size={52} />}
      <h1>{first ? 'Welcome to Atrium' : 'Add an account'}</h1>
      <p>
        {hosted
          ? 'Pick a network. It is connected in the Cloud, so its chats show up on all your computers and in the browser. Your messages and sign-ins are kept on that server.'
          : first
            ? 'All your chats in one calm inbox. Atrium connects from this computer, so your messages and sign-ins stay here.'
            : 'Pick a network. You sign in from this computer. Your messages and sign-ins stay here. You can add more than one account per network.'}
      </p>
      {first && !hosted && <SyncWelcome />}
      {first && <LookAround />}
      {available.length === 0 && (
        <span className="spinner" role="status" aria-label="Loading networks" />
      )}
      <div className="networks">
        {available.map((n) => (
          <button key={n.id} onClick={() => onPick(n)}>
            <NetworkBadge id={n.id} size={40} brand />
            <span>{n.name}</span>
            <small>
              {counts[n.id] ? `${counts[n.id]} connected` : n.aside ? 'On this computer' : ''}
            </small>
          </button>
        ))}
      </div>
      {hosted && available.length > 0 && !both.on && both.can && (
        <p>
          {isWebVersion
            ? 'Snapchat does not work in the Cloud. Connect it in the Atrium app on your computer, and show the chats of that computer here as well.'
            : 'Snapchat does not work in the Cloud, only on this computer.'}{' '}
          <button type="button" className="link-btn" onClick={() => toggleBoth(both)}>
            {BOTH_LABEL}
          </button>
        </p>
      )}
      {!isWebVersion && (
        <button className="btn" onClick={() => useStore.getState().setView('move-accounts')}>
          Bring all accounts over from Beeper or another app
        </button>
      )}
      {planned.length > 0 && (
        <div className="planned">
          <h2 className="section-label">Coming later</h2>
          <ul>
            {planned.map((n) => (
              <li key={n.id} aria-disabled="true">
                <NetworkBadge id={n.id} size={22} brand /> {n.name}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Page>
  )
}

/** Atrium and the network side by side; the line between them closes once they are connected. */
export function Pair({ network, done = false }: { network: string; done?: boolean }) {
  return (
    <div className="pair" data-done={done} aria-hidden="true">
      <Logo size={56} />
      <span className="pair-line">
        {done && (
          <span>
            <Check size={12} strokeWidth={3} />
          </span>
        )}
      </span>
      <NetworkBadge id={network} size={56} brand />
    </div>
  )
}

export function Page({
  stages = STAGES,
  stage,
  onBack,
  children,
}: {
  stages?: string[]
  stage: number
  onBack?: () => void
  children: React.ReactNode
}) {
  return (
    <main className="page scroll">
      {onBack && (
        <button className="btn page-back" onClick={onBack}>
          <ArrowLeft size={15} /> Back
        </button>
      )}
      <div className="connect">
        <ol className="stages" aria-label="Progress">
          {stages.map((label, i) => (
            <li key={label} aria-current={i === stage ? 'step' : undefined} data-done={i < stage}>
              <span>
                {i < stage && <Check size={13} aria-hidden="true" />}
                {label}
              </span>
            </li>
          ))}
        </ol>
        {children}
      </div>
    </main>
  )
}

export function Step({
  name,
  network,
  onBack,
  onRestart,
  backLabel,
}: {
  name: string
  network: string
  onBack: () => void
  onRestart: () => void
  /** Shows a button of its own under the step, for a page without a Back button. */
  backLabel?: string
}) {
  const { step, busy, error, extra } = useStore((s) => s.login)
  const { followLogin } = useStore.getState()
  const loginId = step?.login_id
  const stepError = step?.error
  const waiting = step?.type === 'display_and_wait' && !stepError

  useEffect(() => {
    if (!waiting) return
    const controller = new AbortController()
    void followLogin(controller.signal)
    return () => controller.abort()
  }, [waiting, loginId, step?.step_id, followLogin])

  if (!step) {
    return busy || !error ? (
      <span className="waiting">
        <span className="spinner" role="status" aria-label="Starting" /> Starting…
      </span>
    ) : (
      <>
        <Problem text={friendlyError(error, name)} />
        <div className="connect-actions">
          <button className="btn primary" onClick={onRestart}>
            Try again
          </button>
          <button className="btn" onClick={onBack}>
            {backLabel ?? 'Go back'}
          </button>
        </div>
      </>
    )
  }

  const problem = error ?? stepError
  const failed = !!problem
  const text = problem ? friendlyError(problem, name) : null
  const dead = step.type === 'display_and_wait' && !!stepError

  return (
    <>
      {step.type !== 'complete' && step.instructions && <p>{tidy(step.instructions)}</p>}
      {text && (
        <Problem text={text}>
          {dead && (
            <button className="btn" onClick={onRestart}>
              Try again
            </button>
          )}
        </Problem>
      )}
      {step.type === 'display_and_wait' && !dead && (
        <Display step={step} network={network} name={name} onRestart={onRestart} />
      )}
      {step.type === 'user_input' && network === 't3code' && !isWebVersion && (
        <ConnectHere read={step.step_id.endsWith('.read')} busy={busy} />
      )}
      {step.type === 'user_input' && (
        <Fields key={step.step_id} step={step} busy={busy} failed={failed} />
      )}
      {step.type === 'cookies' && <CookieLogin name={name} busy={busy} failed={failed} />}
      {step.type === 'webauthn' && (
        <Problem text="This sign-in needs a passkey, which Atrium does not support yet. Go back and choose another way to sign in." />
      )}
      {step.type === 'complete' &&
        (extra ? (
          <Restored text={step.instructions} />
        ) : (
          <Done accountId={step.complete?.account_id} name={name} />
        ))}
      {backLabel && step.type !== 'complete' && (
        <button className="link-btn fine" onClick={onBack}>
          {backLabel}
        </button>
      )}
    </>
  )
}
