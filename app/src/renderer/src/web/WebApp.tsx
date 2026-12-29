import { ChevronRight, KeyRound, Laptop, Server } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import { App } from '@/App'
import { createHttpClient, type AtriumClient } from '@/api/http'
import { setClient } from '@/api/session'
import { Arcade } from '@/components/Arcade'
import { Logo } from '@/components/Logo'
import { LogoLoading } from '@/components/LogoLoading'
import { AuthCard, Field, Problem, useSubmit } from '@/features/sync/authKit'
import { EmailFlow } from '@/features/sync/EmailFlow'
import { syncError } from '@/features/sync/forms'
import { CloudTerms } from '@/features/sync/Cloud'
import { useSignIn } from '@/features/sync/SecondStep'
import type { SyncCloud } from '@/api/types'
import { isPane, leads } from '@/lib/page'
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
import { biometricsName, hasBiometrics } from '@/lib/biometrics'
import { followAhead } from './ahead'
import { followCopy, startFromCopy } from './copy'
import { Home } from './home'
import { addPasskey, canUsePasskeys, withPasskey } from './passkey'
import { leaveDoor, useDoor } from './door'
import type { Line } from './line'
import { MEDIA_BASE, serveMedia } from './media'
import { followBackButton } from './backButton'
import { canOfferPasskey } from './move'
import { followMoved } from './moved'
import { followMainWindow } from './ownWindow'
import { followNotifications } from './push'
import { followShared, forgetOldShared } from './shared'
import { sessionEnded, signOutOfBrowser } from './runtime'
import {
  arrived,
  chooseComputer,
  chosenComputer,
  leavingComputer,
  loadSession,
  saveSession,
  takeNotice,
  type WebSession,
} from './session'
import { Tunnel } from './tunnel'
import { followTheme, isInstalled } from './installed'
import { followKeyboard } from './viewport'

/** Only for who is not signed in, so nobody else waits for it. Without it there is still a way in. */
const Landing = lazy<ComponentType<{ onSignIn: () => void }>>(() =>
  import('./landing/Landing').then(
    ({ Landing }) => ({ default: Landing }),
    () => ({
      default: function Skip({ onSignIn }: { onSignIn: () => void }) {
        useEffect(onSignIn, [onSignIn])
        return null
      },
    }),
  ),
)

/** Atrium in the browser: what it is, sign in, reach one of your computers, and then the app itself. */
export function WebApp() {
  const [session, setSession] = useState(loadSession)
  // With a list from last time the app is there at once, and connects behind it.
  const [ready, setReady] = useState(() => !!session && startFromCopy(session))
  // Only for who has to sign in; it stays until the app is there, so that nothing jumps.
  const [arcade] = useState(!session)
  // A passkey of the old address does not work on this one.
  const [offer, setOffer] = useState(() => !!session && canOfferPasskey())
  // Another window or a pane leaves what is about all chats to its tab.
  const [solo] = useState(() => !leads(useStore.getState()))
  const main = ready && !solo
  const { signingIn, go } = useDoor()
  /** The computer that the person chose just now, here or in the settings. */
  const picked = useRef<string | null>(null)
  useEffect(() => {
    if (offer) void canUsePasskeys().then((can) => !can && setOffer(false))
  }, [offer])
  useEffect(followKeyboard, [])
  useEffect(followTheme, [])
  useEffect(forgetOldShared, [])
  useEffect(() => (isPane ? undefined : solo ? followMainWindow() : watchWebUpdate()), [solo])
  useEffect(() => (main ? followBackButton() : undefined), [main])
  useEffect(() => (main ? followNotifications() : undefined), [main])
  useEffect(() => (main ? followShared() : undefined), [main])
  useEffect(() => (main ? followAhead() : undefined), [main])
  useEffect(() => (main ? followMoved(picked.current) : undefined), [main])
  useEffect(() => {
    if (session) leaveDoor()
  }, [session])
  if (ready) return <App />
  if (!session && !signingIn && !solo)
    return (
      <Suspense
        fallback={
          <div className="page-start">
            <div className="stage" role="status" aria-label="Loading">
              <LogoLoading />
            </div>
          </div>
        }
      >
        <Landing onSignIn={() => go(true)} />
      </Suspense>
    )
  return (
    <div className="app">
      <main className={arcade ? 'web-gate split' : 'web-gate'}>
        <div className="web-pane scroll">
          <h1 className="web-brand">
            {session ? (
              <>
                <Logo size={32} />
                Atrium
              </>
            ) : (
              <button type="button" title="What is Atrium?" onClick={() => go(false)}>
                <Logo size={32} />
                Atrium
              </button>
            )}
          </h1>
          {session && offer ? (
            <OfferPasskey session={session} onDone={() => setOffer(false)} />
          ) : session ? (
            <Computers
              session={session}
              onPick={(id) => (picked.current = id)}
              onReady={() => setReady(true)}
            />
          ) : (
            <Gate onSession={setSession} />
          )}
        </div>
        {arcade && (
          <Arcade note="Encrypted all the way. The server in between cannot read along." />
        )}
      </main>
    </div>
  )
}

function Gate({ onSession }: { onSession: (session: WebSession) => void }) {
  const [notice] = useState(takeNotice)
  const [info, setInfo] = useState<AuthInfo | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  /** Null when the person did not choose: then the server decides. */
  const [email, setEmail] = useState<boolean | null>(null)
  /** Signed in, and still to hear whether a passkey does it the next time. */
  const [offer, setOffer] = useState<WebSession | null>(null)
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
        void canUsePasskeys().then((can) => (can ? setOffer(session) : onSession(session)))
      }),
    [onSession],
  )

  // The sign-in screens of the app ask the core. There is none yet, so this answers them.
  useEffect(() => {
    setClient({
      syncEmailStart: ({ email }: { email: string }) => signIn.sendCode(email),
      syncEmailVerify: (code: string) => signIn.verify(code).then(() => ({ exists: true })),
      syncEmailUnlock: (key: string, code?: string) => signIn.withRecoveryKey(key, code),
      syncPairStart: () => signIn.askComputer(),
      syncPairStatus: () => signIn.pairStatus(),
      syncPairConfirm: (yes: boolean) => signIn.pairConfirm(yes),
      syncStatus: () => Promise.reject(new Error('Not connected to a computer yet')),
    } as unknown as AtriumClient)
    authInfo().then(setInfo, (e: unknown) => setProblem(syncError(e)))
  }, [signIn])

  if (offer) return <OfferPasskey session={offer} onDone={() => onSession(offer)} />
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
  // Where no account has a password there is nothing to type one for.
  const byEmail = info.method === 'infaris' && (email ?? !info.passwords)
  const passkey = (
    <PasskeyButton
      onPasskey={async () => {
        const session = await withPasskey()
        saveSession(session, keep.current)
        onSession(session)
      }}
    />
  )
  return (
    <>
      {notice && <Problem text={notice} />}
      {byEmail ? (
        <EmailFlow
          server={location.origin}
          browser
          stay={staying}
          instead={passkey}
          onPassword={info.passwords ? () => setEmail(false) : undefined}
        />
      ) : (
        <PasswordForm
          signIn={signIn}
          stay={staying}
          instead={passkey}
          onEmail={info.method === 'infaris' ? () => setEmail(true) : undefined}
        />
      )}
      {info.moved && <OtherAddress {...info.moved} />}
    </>
  )
}

/** Leads to the other address: from the old one, or to it for a passkey that was made there. */
function OtherAddress({ from, to }: { from: string; to: string }) {
  const old = location.origin === from
  if (!old && location.origin !== to) return null
  return (
    <p className="auth-switch">
      <button type="button" onClick={() => location.assign(`${old ? to : from}/#sign-in`)}>
        {old ? 'Sign in on the new address' : 'My passkey is from the old address'}
      </button>
    </p>
  )
}

function PasswordForm({
  signIn,
  stay,
  instead,
  onEmail,
}: {
  signIn: SignIn
  stay: React.ReactNode
  instead: React.ReactNode
  /** For an account without a password, which was made with a code by email. */
  onEmail?: () => void
}) {
  const [user, setUser] = useState('')
  const [password, setPassword] = useState('')
  const { busy, error, signIn: send, step } = useSignIn()
  if (step) return <AuthCard title="Two-step verification">{step}</AuthCard>
  return (
    <AuthCard title="Sign in to Atrium" sub="Your chats, through your own computer.">
      {instead}
      <form
        className="sync-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void send((code) => signIn.withPassword(user, password, code))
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
        {onEmail && (
          <div className="auth-links">
            <button type="button" onClick={onEmail}>
              My account has no password
            </button>
          </div>
        )}
      </form>
    </AuthCard>
  )
}

/** The quickest way in, for who made a passkey before. Not there when the browser cannot do it. */
function PasskeyButton({ onPasskey }: { onPasskey: () => Promise<void> }) {
  const [can, setCan] = useState(false)
  const { busy, error, run } = useSubmit()
  useEffect(() => void canUsePasskeys().then(setCan), [])
  if (!can) return null
  return (
    <div className="web-passkey">
      <button className="btn" type="button" disabled={busy} onClick={() => void run(onPasskey)}>
        <KeyRound size={16} aria-hidden="true" />
        {busy ? 'Waiting for your device…' : 'Sign in with a passkey'}
      </button>
      {error && <Problem text={error} />}
      <p>or</p>
    </div>
  )
}

/** The server only takes a new passkey shortly after signing in (docs/sync.md). */
function OfferPasskey({ session, onDone }: { session: WebSession; onDone: () => void }) {
  const { busy, error, run } = useSubmit()
  const [bio, setBio] = useState(false)
  useEffect(() => void hasBiometrics().then(setBio), [])
  return (
    <AuthCard
      title="Sign in with a passkey next time?"
      sub="Then you need no password, code or other computer."
    >
      {bio && <p>{`Your device asks for ${biometricsName()}.`}</p>}
      <p>
        The passkey also opens your encrypted data, so only make one on a device that is yours. You
        can remove it in Settings, Account and sync.
      </p>
      {error && <Problem text={error} />}
      <button
        className="btn primary"
        type="button"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            await addPasskey(session)
            onDone()
          })
        }
      >
        {busy ? 'Waiting for your device…' : 'Make a passkey'}
      </button>
      <button className="btn" type="button" disabled={busy} onClick={onDone}>
        Not now
      </button>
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
      {cloud?.state === 'off' && cloud.full && (
        <p>Atrium in the cloud is full right now. Try again later.</p>
      )}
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

/** With a slow answer the app shows itself, with what it waits for. */
const FIRST_CHATS_MS = 6000

/** The logo stays until there are chats, instead of an empty list in between. */
function firstChats(): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      stop()
      resolve()
    }
    const timer = setTimeout(done, FIRST_CHATS_MS)
    const stop = useStore.subscribe((s) => (s.loaded || s.loadError) && done())
    const { loaded, loadError } = useStore.getState()
    if (loaded || loadError) done()
  })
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
      await serveMedia(home.tunnelFor, home.beside)
      const client = createHttpClient(
        { baseUrl: MEDIA_BASE, token: '', version: '' },
        home.transport,
      )
      await useStore.getState().connect(client)
      await firstChats()
      followCopy(session, id)
      void home.look()
      reopen()
      if (leavingComputer()) onPick(id)
      arrived()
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
        if (!pick && found.length > 1 && !chosen) {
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
  const pick = (id: string): void => {
    onPick(id)
    void join(id)
  }
  const from = list.find((c) => c.id === leavingComputer())
  return (
    <AuthCard
      title="Choose a computer"
      sub="These have Atrium running right now."
      onBack={from && (() => pick(from.id))}
    >
      <div className="sync-form">
        <div className="auth-options">
          {list.map((c) => (
            <button key={c.id} type="button" onClick={() => pick(c.id)}>
              {c.alwaysOn ? (
                <Server size={20} aria-hidden="true" />
              ) : (
                <Laptop size={20} aria-hidden="true" />
              )}
              <span>
                <b>{c.name}</b>
                {c.alwaysOn && <small>Cloud</small>}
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
