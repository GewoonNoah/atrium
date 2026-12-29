import { ExternalLink } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { CalendarAccount, CalendarProvider } from '@/api/calendar'
import { getClient } from '@/api/session'
import type { AgentRequest } from '@/api/types'
import type { CalendarOffer } from '@/lib/calendarOffer'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { canSignInHere, useCalendar } from '@/store/calendar'
import { Buttons, closeDialog, Modal, useAction } from '../dialogs/kit'
import { useBrowserSignIn } from '../useBrowserSignIn'

interface Way {
  provider: CalendarProvider
  title: string
  text: string
  /** You sign in on the page of the provider. */
  browser?: boolean
}

const WAYS: Way[] = [
  {
    provider: 'infaris',
    title: 'Calendar by Infaris',
    text: 'One sign-in, and every calendar you connected there comes along: Google, iCloud, Outlook and others.',
    browser: true,
  },
  {
    provider: 'google',
    title: 'Google',
    text: 'With an app password of your Google account.',
  },
  {
    provider: 'microsoft',
    title: 'Microsoft 365 or Outlook.com',
    text: 'You sign in with your own browser, often with one click.',
    browser: true,
  },
  { provider: 'icloud', title: 'iCloud', text: 'With an app password of your Apple Account.' },
  {
    provider: 'caldav',
    title: 'Another calendar (CalDAV)',
    text: 'Nextcloud, Fastmail, your own server: anything with CalDAV and a password.',
  },
  {
    provider: 'feed',
    title: 'Calendar address (iCal)',
    text: 'An address that ends in .ics, such as holidays or a shared calendar. You can only look at it.',
  },
]

const SHOWN = WAYS.filter((w) => canSignInHere(w.provider))

const APP_PASSWORDS: Partial<Record<CalendarProvider, string>> = {
  google: 'https://myaccount.google.com/apppasswords',
  icloud: 'https://account.apple.com/account/manage',
}

const calls = {
  start: (ask: { provider?: CalendarProvider; account_id?: string; email?: string }) =>
    getClient().calendar.startSignIn(ask),
  look: (id: string) => getClient().calendar.signInState(id),
  cancel: (id: string) => getClient().calendar.cancelSignIn(id),
}

export function AddCalendar({
  account,
  ask,
  offer,
  onAdded,
}: {
  account?: CalendarAccount
  /** What an AI agent asked for, filled in already. */
  ask?: AgentRequest
  /** The calendar of an account that was just connected. */
  offer?: CalendarOffer
  /** Goes on with something else instead of closing. */
  onAdded?: () => void
}) {
  const [provider, setProvider] = useState<CalendarProvider>(
    account?.provider ?? ask?.calendar?.provider ?? offer?.provider ?? SHOWN[0]!.provider,
  )
  // What fits is chosen already; the other ways are there for when it does not work.
  const [choosing, setChoosing] = useState(!offer)
  const [email, setEmail] = useState(account?.email ?? ask?.calendar?.email ?? offer?.email ?? '')
  const [password, setPassword] = useState(offer?.password ?? '')
  const [url, setUrl] = useState(offer?.url ?? '')
  const [name, setName] = useState('')
  const { busy, error, setError, run } = useAction()
  const { waiting, signIn, stop } = useBrowserSignIn(calls)
  const server = useCalendar((s) => !!s.overview?.server)
  const way = WAYS.find((w) => w.provider === provider)!
  const passwords = APP_PASSWORDS[provider]
  // In a low window the fields are below the choices: show them after a choice.
  const fields = useRef<HTMLSpanElement>(null)
  const chosen = useRef(provider)
  useEffect(() => {
    if (chosen.current === provider) return
    chosen.current = provider
    fields.current?.parentElement?.lastElementChild?.scrollIntoView({ block: 'nearest' })
  }, [provider])

  const finished = useRef(false)
  const answer = (status: 'done' | 'declined'): void => {
    if (!ask || finished.current) return
    finished.current = true
    void useStore
      .getState()
      .answerAgent(ask, status)
      .catch(() => undefined)
  }
  const close = (): void => {
    stop()
    closeDialog()
    answer('declined')
  }

  const added = async (a: CalendarAccount): Promise<void> => {
    answer('done')
    await useCalendar.getState().load()
    const s = useStore.getState()
    if (a.secret_in === 'file')
      s.showToast(
        'This computer has no keychain, so the password is in a file that only you can read',
      )
    if (account) return closeDialog()
    if (offer) {
      // They were busy with something else, so they stay there.
      s.showToast('The calendar is connected', {
        tone: 'done',
        action: { label: 'Open', run: () => useStore.getState().setView('calendar') },
      })
      return onAdded ? onAdded() : closeDialog()
    }
    s.setView('calendar')
    // What is in Calendar by Infaris as well: the mailboxes, so nobody types those again.
    const boxes =
      a.provider === 'infaris'
        ? await getClient()
            .calendar.mailboxes(a.id)
            .catch(() => [])
        : []
    const known = new Set(s.mail.boxes.map((b) => b.email.toLowerCase()))
    if (boxes.some((b) => !known.has(b.email.toLowerCase())))
      s.openDialog({ type: 'calendar-mail', accountId: a.id })
    else closeDialog()
  }

  const submit = (): void =>
    void run(async () => {
      const calendar = getClient().calendar
      if (way.browser) {
        const email = provider === offer?.provider ? offer.email : undefined
        const done = await signIn(account ? { account_id: account.id } : { provider, email })
        if (done?.account) await added(done.account)
        return
      }
      if (account) return added(await calendar.changeAccount(account.id, { password }))
      const who = provider === 'caldav' ? { username: email.trim() } : { email: email.trim() }
      await added(
        await calendar.add(
          provider === 'feed'
            ? { provider, url: url.trim(), name: name.trim() }
            : { provider, ...who, password, url: url.trim() },
        ),
      )
    })

  const ready =
    way.browser ||
    (account
      ? !!password
      : provider === 'feed'
        ? !!url.trim()
        : !!email.trim() && !!password && (provider !== 'caldav' || !!url.trim()))

  return (
    <Modal
      label="Connect a calendar"
      title={
        account
          ? `Sign in again for ${account.name}`
          : offer
            ? 'Connect the calendar as well?'
            : 'Connect a calendar'
      }
      sub={
        offer
          ? offer.email
            ? `Then the appointments of ${offer.email} are in Atrium too.`
            : 'Then your appointments are in Atrium too.'
          : undefined
      }
      width={540}
      onClose={close}
      onSubmit={submit}
      busy={busy}
      error={error}
      foot={
        <Buttons
          onClose={close}
          cancel={offer ? 'Not now' : undefined}
          label={way.browser ? 'Sign in' : 'Connect'}
          busyLabel={waiting ? 'Waiting for your browser…' : 'Checking…'}
          busy={busy}
          disabled={!ready}
        />
      }
    >
      {!account && (
        <div className="mail-ways" role="radiogroup" aria-label="Kind of calendar">
          {(choosing ? SHOWN : [way]).map((w) => (
            <label key={w.provider} className="mail-way">
              <input
                type="radio"
                name="way"
                checked={provider === w.provider}
                data-autofocus={
                  w.provider ===
                    (ask?.calendar?.provider ?? offer?.provider ?? SHOWN[0]!.provider) || undefined
                }
                disabled={busy}
                onChange={() => {
                  setProvider(w.provider)
                  setPassword('')
                  setUrl('')
                  setError(null)
                }}
              />
              <span>
                <b>{w.title}</b>
                <span>{w.text}</span>
              </span>
            </label>
          ))}
        </div>
      )}

      {!choosing && !busy && (
        <button type="button" className="link-btn mail-way-more" onClick={() => setChoosing(true)}>
          Choose something else
        </button>
      )}

      {!account && server && (
        <p className="dlg-note">
          {isWebVersion
            ? 'It is kept in the Cloud, so it works on all your devices while your computers are off. Calendar by Infaris and Microsoft you connect in the app on your computer, while it shows the chats of the Cloud.'
            : 'It is kept in the Cloud, so it works on all your devices while your computers are off.'}
        </p>
      )}

      <span ref={fields} />
      {way.browser && (
        <p className="dlg-note" role="status">
          {waiting
            ? 'Finish signing in on the page in your browser. Atrium goes on by itself.'
            : provider === 'infaris'
              ? 'Atrium opens infaris.com in your browser. It never sees your password. What you change here goes to the calendar where it belongs.'
              : 'Atrium opens the page of Microsoft in your browser. It never sees your password, and you can take the access back at Microsoft at any time.'}
        </p>
      )}

      {provider === 'feed' && (
        <>
          <label className="mail-form-field">
            <span className="dlg-label">Address of the calendar</span>
            <input
              className="input"
              type="url"
              value={url}
              placeholder="https://example.com/calendar.ics"
              spellCheck={false}
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
          <label className="mail-form-field">
            <span className="dlg-label">Name (optional)</span>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        </>
      )}

      {!way.browser && provider !== 'feed' && (
        <>
          {offer?.password && password === offer.password && (
            <p className="dlg-note">The password that you just gave for your mail is filled in.</p>
          )}
          {passwords && (
            <p className="dlg-note">
              {provider === 'google'
                ? 'Google asks for an app password: 16 letters that you can withdraw at any time. It needs 2-step verification to be on.'
                : 'Apple asks for an app password, which you make under Sign-In and Security.'}{' '}
              <a href={passwords} target="_blank" rel="noreferrer">
                Make an app password <ExternalLink size={12} aria-hidden="true" />
              </a>
            </p>
          )}
          {provider === 'caldav' && !account && (
            <label className="mail-form-field">
              <span className="dlg-label">Address of the server</span>
              <input
                className="input"
                type="url"
                value={url}
                placeholder="https://cloud.example.com"
                spellCheck={false}
                onChange={(e) => setUrl(e.target.value)}
              />
            </label>
          )}
          {!account && (
            <label className="mail-form-field">
              <span className="dlg-label">
                {provider === 'caldav' ? 'Username' : 'Email address'}
              </span>
              <input
                className="input"
                type={provider === 'caldav' ? 'text' : 'email'}
                value={email}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
          )}
          <label className="mail-form-field">
            <span className="dlg-label">{passwords ? 'App password' : 'Password'}</span>
            <input
              className="input"
              type="password"
              value={password}
              autoComplete="off"
              data-autofocus={account ? true : undefined}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        </>
      )}
    </Modal>
  )
}
