import { ChevronRight, Laptop, Server } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { App } from '@/App'
import { createHttpClient, type AtriumClient } from '@/api/http'
import { setClient } from '@/api/session'
import { Logo } from '@/components/Logo'
import { LogoLoading } from '@/components/LogoLoading'
import { AuthCard, Field, Problem, useSubmit } from '@/features/sync/authKit'
import { EmailFlow } from '@/features/sync/EmailFlow'
import { syncError } from '@/features/sync/forms'
import { CloudTerms } from '@/features/sync/Cloud'
import type { SyncCloud } from '@/api/types'
import { reopen, watchWebUpdate } from '@/lib/webUpdate'
import { useStore } from '@/store'
import {
  authInfo,
  computers,
  isSignedOut,
  keepCloud,
  setCloud,
  SignIn,
  unlockCloud,
  type AuthInfo,
  type Computer,
} from './account'
import { followAhead } from './ahead'
import { followCopy, startFromCopy } from './copy'
import { Home } from './home'
import { Arcade } from './Arcade'
import type { Line } from './line'
import { MEDIA_BASE, serveMedia } from './media'
import { followBackButton } from './backButton'
import { followMoved } from './moved'
import { followNotifications } from './push'
import { sessionEnded, signOutOfBrowser } from './runtime'
import {
  chooseComputer,
  chosenComputer,
  loadSession,
  mustAsk,
  saveSession,
  takeNotice,
  type WebSession,
} from './session'
import { Tunnel } from './tunnel'
import { followTheme, isInstalled } from './installed'
import { followKeyboard } from './viewport'

/** Atrium in the browser: sign in, reach one of your computers, and then the app itself. */
export function WebApp() {
  const [session, setSession] = useState(loadSession)
  // With a list from last time the app is there at once, and connects behind it.
  const [ready, setReady] = useState(() => !!session && startFromCopy(session))
  // Only for who has to sign in; it stays until the app is there, so that nothing jumps.
  const [arcade] = useState(!session)
  /** The computer that the person chose from the list just now. */
  const picked = useRef<string | null>(null)
  useEffect(followKeyboard, [])
  useEffect(followTheme, [])
  useEffect(watchWebUpdate, [])
  useEffect(() => (ready ? followBackButton() : undefined), [ready])
  useEffect(() => (ready ? followNotifications() : undefined), [ready])
  useEffect(() => (ready ? followAhead() : undefined), [ready])
  useEffect(() => (ready ? followMoved(picked.current) : undefined), [ready])
  if (ready) return <App />
  return (
    <div className="app">
      <main className={arcade ? 'web-gate split' : 'web-gate'}>
        <div className="web-pane scroll">
          <div className="web-brand">
            <Logo size={32} />
            Atrium
          </div>
          {session ? (
            <Computers
              session={session}
              onPick={(id) => (picked.current = id)}
              onReady={() => setReady(true)}
            />
          ) : (
            <Gate onSession={setSession} />
          )}
        </div>
        {arcade && <Arcade />}
      </main>
    </div>
  )
}

function Gate({ onSession }: { onSession: (session: WebSession) => void }) {
  const [notice] = useState(takeNotice)
  const [info, setInfo] = useState<AuthInfo | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [password, setPassword] = useState(false)
  // An icon on the home screen is there to stay; without this, closing it would sign you out.
  const [stay, setStay] = useState(isInstalled)
  const keep = useRef(stay)
  useEffect(() => {
    keep.current = stay
  }, [stay])

  const signIn = useMemo(
    () =>
      new SignIn((session) => {
        saveSession(session, keep.current)
        onSession(session)
      }),
    [onSession],
  )

  // The sign-in screens of the app ask the core. There is none yet, so this answers them.
  useEffect(() => {
    setClient({
      syncEmailStart: ({ email }: { email: string }) => signIn.sendCode(email),
      syncEmailVerify: (code: string) => signIn.verify(code).then(() => ({ exists: true })),
      syncEmailUnlock: (key: string) => signIn.withRecoveryKey(key),
      syncPairStart: () => signIn.askComputer(),
      syncPairStatus: () => signIn.pairStatus(),
      syncStatus: () => Promise.reject(new Error('Not connected to a computer yet')),
    } as unknown as AtriumClient)
    authInfo().then(setInfo, (e: unknown) => setProblem(syncError(e)))
  }, [signIn])

  if (problem)
    return (
      <AuthCard title="Atrium">
        <Problem text={problem} />
        <button className="btn primary" type="button" onClick={() => location.reload()}>
          Try again
        </button>
      </AuthCard>
    )
  if (!info)
    return (
      <div className="stage" role="status" aria-label="Loading">
        <LogoLoading />
      </div>
    )
  const staying = (
    <label className="web-stay">
      <input type="checkbox" checked={stay} onChange={(e) => setStay(e.target.checked)} />
      <span>
        <b>Stay signed in</b>
        <small>
          Only on a computer or phone that is yours. Your chat list stays there, encrypted, so that
          Atrium opens right away.
        </small>
      </span>
    </label>
  )
  const byEmail = info.method === 'infaris' && !password
  return (
    <>
      {notice && <Problem text={notice} />}
      {byEmail ? (
        <EmailFlow
          server={location.origin}
          browser
          stay={staying}
          onPassword={info.passwords ? () => setPassword(true) : undefined}
        />
      ) : (
        <PasswordForm
          signIn={signIn}
          stay={staying}
          onBack={info.method === 'infaris' ? () => setPassword(false) : undefined}
        />
      )}
    </>
  )
}

function PasswordForm({
  signIn,
  stay,
  onBack,
}: {
  signIn: SignIn
  stay: React.ReactNode
  onBack?: () => void
}) {
  const [user, setUser] = useState('')
  const [password, setPassword] = useState('')
  const { busy, error, run } = useSubmit()
  return (
    <AuthCard
      title="Sign in to Atrium"
      sub="Your chats, through your own computer."
      onBack={onBack}
    >
      <form
        className="sync-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void run(() => signIn.withPassword(user, password))
        }}
      >
        <Field label="Account name">
          <input
            className="input"
            value={user}
            onChange={(e) => setUser(e.target.value)}
            autoComplete="username"
            spellCheck={false}
            autoFocus
          />
        </Field>
        <Field label="Password">
          <input
            className="input"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
        </Field>
        {error && <Problem text={error} />}
        {stay}
        <button className="btn primary" type="submit" disabled={busy || !user.trim() || !password}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </AuthCard>
  )
}

const LOOK_AGAIN = 4000
const CLOUD_AGAIN = 15_000

/** Nothing to connect to: offers the cloud where the server has it, or says how to go on with a computer. */
function NoComputer({
  session,
  error,
  signOut,
}: {
  session: WebSession
  error: string | null
  signOut: React.ReactNode
}) {
  const [cloud, setCloudState] = useState<SyncCloud | null>(null)
  const [asking, setAsking] = useState(false)
  const submit = useSubmit()
  useEffect(() => {
    let alive = true
    const look = (): void =>
      void keepCloud(session).then(
        (c) => alive && setCloudState(c),
        () => undefined, // the page works without it
      )
    look()
    const timer = setInterval(look, CLOUD_AGAIN)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [session])

  if (cloud?.available && cloud.state === 'locked')
    return (
      <AuthCard
        title="Atrium in the cloud is locked"
        sub={
          cloud.paused
            ? 'You locked it. Your chats are still there, encrypted. No messages come in until you unlock it.'
            : 'The server started again, and gets the key from this browser.'
        }
      >
        {submit.error && <Problem text={submit.error} />}
        <button
          className="btn primary"
          type="button"
          disabled={submit.busy}
          onClick={() =>
            void submit.run(async () => setCloudState(await unlockCloud(session, true)))
          }
        >
          {submit.busy ? 'Unlocking…' : 'Unlock'}
        </button>
        {signOut}
      </AuthCard>
    )

  if (cloud?.available && cloud.state === 'on')
    return (
      <AuthCard
        title="Atrium in the cloud is starting"
        sub="This page goes on by itself as soon as it is there."
      >
        <span className="spinner" role="status" aria-label="Connecting" />
        {error && <Problem text={error} />}
        {signOut}
      </AuthCard>
    )
  if (asking)
    return (
      <AuthCard title="Turn on Atrium in the cloud?" onBack={() => setAsking(false)}>
        <CloudTerms />
        {submit.error && <Problem text={submit.error} />}
        <button
          className="btn primary"
          type="button"
          disabled={submit.busy}
          onClick={() =>
            void submit.run(async () => {
              setCloudState(await setCloud(session, true))
              setAsking(false)
            })
          }
        >
          {submit.busy ? 'Turning on…' : 'Turn on'}
        </button>
      </AuthCard>
    )
  const offer = cloud?.available && cloud.state !== 'deleting' && !cloud.full
  return (
    <AuthCard
      title={offer ? 'Your computer cannot be reached' : 'No computer to connect to'}
      sub={
        offer
          ? 'Your chats are on your own computer. Turn it on, or let Atrium run in the cloud so that it no longer has to be on.'
          : 'Your chats are on your own computer, so this page needs it to be on.'
      }
    >
      {offer && (
        <button className="btn primary" type="button" onClick={() => setAsking(true)}>
          Use Atrium in the cloud
        </button>
      )}
      {offer && <p>Or use your computer:</p>}
      <ol className="web-steps">
        <li>Turn the computer on and open Atrium.</li>
        <li>Go to Settings, Cloud and browser.</li>
        <li>Turn on “Open this computer elsewhere”.</li>
      </ol>
      {error && <Problem text={error} />}
      <p className="auth-switch" role="status">
        This page goes on by itself as soon as it finds one.
      </p>
      {signOut}
    </AuthCard>
  )
}

/** Finds the computer. With one there is nothing to choose; without one it keeps looking. */
function Computers({
  session,
  onPick,
  onReady,
}: {
  session: WebSession
  onPick: (id: string) => void
  onReady: () => void
}) {
  const [list, setList] = useState<Computer[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [joining, setJoining] = useState(false)
  const busy = useRef(false)
  const ready = useRef(false)

  const join = async (id: string, begun?: Promise<Line>): Promise<void> => {
    if (busy.current) return
    busy.current = true
    setJoining(true)
    try {
      // It may be the cloud, which waits for its key after it started again.
      const tunnel = new Tunnel(session, id, begun)
      tunnel.onSignedOut = sessionEnded
      tunnel.onUnreachable = () => void keepCloud(session).catch(() => undefined)
      await tunnel.connect()
      chooseComputer(id)
      const home = new Home(session, tunnel)
      await serveMedia(home.tunnelFor)
      const client = createHttpClient(
        { baseUrl: MEDIA_BASE, token: '', version: '' },
        home.transport,
      )
      await useStore.getState().connect(client)
      followCopy(session, id)
      void home.look()
      reopen()
      ready.current = true
      onReady()
    } catch (e) {
      setError(syncError(e))
      setJoining(false)
      busy.current = false
    }
  }
  const joinRef = useRef(join)
  useEffect(() => {
    joinRef.current = join
  })

  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const cloud = keepCloud(session).catch(() => null)
    const look = async (): Promise<void> => {
      try {
        const found = await computers(session)
        if (!alive) return
        setList(found)
        const chosen = chosenComputer()
        let pick = found.find((c) => c.id === chosen) ?? (found.length === 1 ? found[0] : null)
        // The same chats on every device: those of the cloud, unless the person chose another.
        if (!pick && found.length > 1 && !chosen && !mustAsk()) {
          const id = (await cloud)?.device_id
          pick = found.find((c) => c.id === id) ?? null
          if (!alive) return
        }
        if (found.length === 0) setError(null)
        if (pick) await joinRef.current(pick.id)
      } catch (e) {
        if (isSignedOut(e)) return sessionEnded()
        if (alive) setError(syncError(e))
      }
      if (alive) timer = setTimeout(() => void look(), LOOK_AGAIN)
    }
    // The computer of last time needs no list. When it is not there, the list says what is.
    const early = window.atriumEarly
    delete window.atriumEarly
    if (early)
      void joinRef
        .current(early.host, early.line)
        .then(() => (alive && !ready.current ? look() : undefined))
    else void look()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [session])

  const signOut = (
    <div className="auth-links">
      <button type="button" onClick={() => void signOutOfBrowser()}>
        Sign out
      </button>
    </div>
  )
  if (joining || (!list && !error))
    return (
      <div className="stage" role="status" aria-label="Connecting to your computer">
        <LogoLoading />
      </div>
    )
  if (!list?.length) return <NoComputer session={session} error={error} signOut={signOut} />
  return (
    <AuthCard title="Choose a computer" sub="These have Atrium running right now.">
      <div className="sync-form">
        <div className="auth-options">
          {list.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => {
                onPick(c.id)
                void join(c.id)
              }}
            >
              {c.alwaysOn ? (
                <Server size={20} aria-hidden="true" />
              ) : (
                <Laptop size={20} aria-hidden="true" />
              )}
              <span>
                <b>{c.name}</b>
                {c.alwaysOn && <small>Always on</small>}
              </span>
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          ))}
        </div>
        {error && <Problem text={error} />}
        {signOut}
      </div>
    </AuthCard>
  )
}
