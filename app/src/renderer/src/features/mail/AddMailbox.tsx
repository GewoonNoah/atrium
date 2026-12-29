import { ExternalLink } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { getClient } from '@/api/session'
import type {
  Mailbox,
  MailGuess,
  MicrosoftApp,
  MailProvider,
  MailServer,
  NewMailbox,
} from '@/api/mail'
import type { AgentRequest } from '@/api/types'
import { calendarOfMailbox, hasCalendar, type CalendarOffer } from '@/lib/calendarOffer'
import { LABEL_COLORS } from '@/lib/labels'
import { boxColor, emailsIn } from '@/lib/mail'
import { useStore } from '@/store'
import { canSignInHere, useCalendar } from '@/store/calendar'
import { AddCalendar } from '../calendar/AddCalendar'
import { confirmRemoveMailbox } from './EditMailbox'
import { fasterWay } from './faster'
import { useMicrosoftSignIn } from './microsoft'
import { Buttons, Modal, closeDialog, errorMessage, useAction } from '../dialogs/kit'

interface Way {
  provider: MailProvider
  title: string
  text: string
  /** Runs in the page of the provider; several can be added at once. */
  web: boolean
}

const WAYS: Way[] = [
  {
    provider: 'microsoft',
    title: 'Microsoft 365 or Outlook.com',
    text: 'You sign in with your own browser, often with one click. Your mail is then in Atrium itself.',
    web: false,
  },
  {
    provider: 'outlook',
    title: 'Outlook for work or school, as a web page',
    text: 'For when your organisation does not allow the way above. You sign in on the page.',
    web: true,
  },
  {
    provider: 'gmail',
    title: 'Gmail',
    text: 'The fastest way: mail is on this computer, and you can search and write in Atrium.',
    web: false,
  },
  {
    provider: 'outlook-live',
    title: 'Outlook.com or Hotmail, as a web page',
    text: 'Sign in at Microsoft, then read and write your mail in Atrium.',
    web: true,
  },
  {
    provider: 'gmail-web',
    title: 'Gmail in its own page',
    text: 'For when app passwords are not allowed, such as at some companies.',
    web: true,
  },
  {
    provider: 'imap',
    title: 'Another mailbox',
    text: 'iCloud, Fastmail, your own domain: anything with IMAP and a password.',
    web: false,
  },
  {
    provider: 'owa',
    title: 'Outlook on your own server',
    text: 'Sign in on your organisation’s Outlook page to use this mailbox in Atrium.',
    web: true,
  },
]

const APP_PASSWORDS = 'https://myaccount.google.com/apppasswords'

const IMAP: MailServer = { host: '', port: 993, security: 'tls' }
const SMTP: MailServer = { host: '', port: 465, security: 'tls' }

/** The colour that the fewest mailboxes have. */
function freeColor(): string {
  const used = useStore.getState().mail.boxes.map((b) => boxColor(b).toUpperCase())
  const count = (c: string): number => used.filter((u) => u === c).length
  return LABEL_COLORS.reduce((best, c) => (count(c) < count(best) ? c : best))
}

/** The calendars of these mailboxes that Atrium does not have yet. */
async function calendarsOf(boxes: Mailbox[], password: string): Promise<CalendarOffer[]> {
  const offers = boxes
    .map((b) => calendarOfMailbox(b, password))
    .filter((o) => o !== null)
    .filter((o) => canSignInHere(o.provider))
  if (offers.length === 0) return []
  await useCalendar.getState().load()
  const { overview } = useCalendar.getState()
  return overview ? offers.filter((o) => !hasCalendar(overview, o)) : []
}

export function AddMailbox({
  ask,
  insteadId,
  email = '',
}: {
  ask?: AgentRequest
  insteadId?: string
  /** Filled in already. */
  email?: string
}) {
  const asked = ask?.mailboxes?.[0]
  const boxes = useStore((s) => s.mail.boxes)
  const [instead] = useState(() => boxes.find((b) => b.id === insteadId))
  const [text, setText] = useState(asked?.email ?? instead?.email ?? email)
  const [picked, setPicked] = useState<MailProvider | null>(
    asked?.provider ?? (instead ? fasterWay(instead, boxes) : null),
  )
  const [guessed, setGuessed] = useState<MailProvider | null>(null)
  const [guessing, setGuessing] = useState(false)
  const [name, setName] = useState(asked?.name ?? instead?.name ?? '')
  const [sender, setSender] = useState(asked?.sender ?? '')
  const [username, setUsername] = useState(asked?.username ?? '')
  const [password, setPassword] = useState('')
  const [imap, setImap] = useState(asked?.imap ?? IMAP)
  const [smtp, setSmtp] = useState(asked?.smtp ?? SMTP)
  const [guess, setGuess] = useState<MailGuess | null>(null)
  const [elsewhere, setElsewhere] = useState('')
  const [url, setUrl] = useState('')
  const [choosing, setChoosing] = useState(false)
  const [shared, setShared] = useState(asked?.session_of ?? '')
  const { busy, error, setError, run } = useAction()
  const finished = useRef(false)
  // The calendars of the new mailboxes. They stay here and not in the store: a password can be with them.
  const [offers, setOffers] = useState<CalendarOffer[]>([])
  const [app, setApp] = useState<MicrosoftApp | null>(null)
  const [clientId, setClientId] = useState('')
  const { waiting, signIn, stop } = useMicrosoftSignIn()
  useEffect(() => {
    getClient()
      .mail.microsoft()
      .then((a) => {
        setApp(a)
        if (a.own) setClientId(a.client_id)
      })
      .catch(() => undefined)
  }, [])

  const emails = useMemo(() => emailsIn(text), [text])
  const several = emails.length > 1
  const first = emails[0] ?? ''

  // The address says who the provider is; what someone picked by hand stays.
  useEffect(() => {
    if (!first) return
    let stale = false
    const timer = setTimeout(() => {
      setGuessing(true)
      getClient()
        .mail.guess(first)
        .then((g) => {
          if (stale) return
          setGuessed(g.provider)
          setGuess(g)
          setElsewhere(g.elsewhere ?? '')
          if (g.imap) setImap(g.imap)
          if (g.smtp) setSmtp(g.smtp)
        })
        .catch(() => undefined)
        .finally(() => !stale && setGuessing(false))
    }, 350)
    return () => {
      stale = true
      setGuessing(false)
      clearTimeout(timer)
    }
  }, [first])

  const ways = several
    ? WAYS.filter((w) => (w.web || w.provider === 'microsoft') && w.provider !== 'owa')
    : WAYS
  const wanted = picked ?? guessed
  const way =
    ways.find((w) => w.provider === wanted) ??
    (several
      ? ways.find((w) => w.provider === (app?.client_id ? 'microsoft' : 'outlook'))
      : undefined)
  // Once it is clear what this is, the other ways step aside for the fields that matter.
  const listed = way && !choosing ? [way] : ways
  // The address does not tell whether the provider moved this mailbox to its new servers already.
  const onOld = !!guess?.old && imap.host.trim().toLowerCase() === guess.old.imap.host
  const switchServers = (): void => {
    const to = onOld ? guess : guess?.old
    if (to?.imap) setImap(to.imap)
    if (to?.smtp) setSmtp(to.smtp)
    setError(null)
  }
  const signedIn = boxes.filter((b) => b.provider === way?.provider && !b.session_of)

  const close = (): void => {
    stop()
    closeDialog()
    if (ask && !finished.current)
      void useStore
        .getState()
        .answerAgent(ask, 'declined')
        .catch(() => undefined)
  }

  const bodyFor = (email: string, w: Way): NewMailbox => ({
    provider: w.provider,
    email,
    name: several ? '' : name.trim(),
    ...(w.web || several ? {} : { sender: sender.trim() }),
    ...(w.web || w.provider === 'microsoft' ? {} : { password }),
    ...(w.provider === 'imap' ? { username: username.trim(), imap, smtp } : {}),
    ...(w.provider === 'owa' ? { url: url.trim() } : {}),
    ...((w.provider === 'outlook' || w.provider === 'microsoft') && shared
      ? { session_of: shared }
      : {}),
  })

  const submit = (): void => {
    if (emails.length === 0) return setError('Fill in an email address')
    if (!way) return setError('Choose what kind of mailbox this is')
    void run(async () => {
      if (way.provider === 'microsoft' && clientId.trim() !== (app?.own ? app.client_id : ''))
        setApp(await getClient().mail.setMicrosoft(clientId))
      const added: Mailbox[] = []
      const failed: string[] = []
      let problem: unknown
      for (const email of emails) {
        try {
          const box =
            way.provider === 'microsoft' && !shared
              ? await signIn({ email, name: several ? '' : name.trim() })
              : await getClient().mail.add(bodyFor(email, way))
          if (!box) return // stopped waiting for the browser
          const color = freeColor()
          useStore.getState().mailboxAdded({ ...box, color })
          // A colour of its own tells ten mailboxes apart. Without it they work just as well.
          void useStore
            .getState()
            .patchMailbox(box.id, { color })
            .catch(() => undefined)
          added.push(box)
        } catch (e) {
          problem = e
          failed.push(email)
        }
      }
      if (failed.length > 0) {
        // What worked is in the list; only the rest stays to try again.
        setText(failed.join('\n'))
        throw several ? new Error(`${failed.join(', ')}: ${errorMessage(problem)}`) : problem
      }
      finished.current = true
      const s = useStore.getState()
      if (ask) void s.answerAgent(ask, 'done').catch(() => undefined)
      const box = added[0]
      if (!box) return closeDialog()
      // Both would show the same mail twice. A person decides, once the new one works.
      const replaces = instead?.email.toLowerCase() === box.email.toLowerCase()
      const calendars = replaces ? [] : await calendarsOf(added, several ? '' : password)
      if (calendars.length > 0) setOffers(calendars)
      else closeDialog()
      if (box.kind === 'web') s.openMailboxPage(box.id)
      else s.openMail({ mailbox: box.id, folder: null })
      if (instead && replaces) confirmRemoveMailbox(instead, true)
      if (box.secret_in === 'file')
        s.showToast(
          'This computer has no keychain, so the password is in a file that only you can read',
        )
    })
  }

  const server = (
    label: string,
    value: MailServer,
    set: (s: MailServer) => void,
    example: string,
  ) => (
    <fieldset className="mail-server-fields">
      <legend className="dlg-label">{label}</legend>
      <input
        className="input"
        value={value.host}
        placeholder={example}
        aria-label={`${label}: server`}
        spellCheck={false}
        onChange={(e) => set({ ...value, host: e.target.value })}
      />
      <input
        className="input"
        inputMode="numeric"
        value={value.port || ''}
        aria-label={`${label}: port`}
        onChange={(e) => set({ ...value, port: Number(e.target.value.replace(/\D/g, '')) })}
      />
      <select
        className="input select"
        value={value.security}
        aria-label={`${label}: security`}
        onChange={(e) => set({ ...value, security: e.target.value as MailServer['security'] })}
      >
        <option value="tls">TLS</option>
        <option value="starttls">STARTTLS</option>
        <option value="none">None (this computer only)</option>
      </select>
    </fieldset>
  )

  const offer = offers[0]
  if (offer)
    return (
      <AddCalendar
        key={`${offer.provider} ${offer.email}`}
        offer={offer}
        onAdded={offers.length > 1 ? () => setOffers(offers.slice(1)) : undefined}
      />
    )

  return (
    <Modal
      label="Add mailbox"
      title="Add mailbox"
      sub={
        ask
          ? asked?.provider === 'microsoft'
            ? 'Your AI agent asks for this. You sign in on the page of the provider; the agent does not see your password.'
            : 'Your AI agent asks for this mailbox. You type the password here; the agent does not see it.'
          : instead
            ? 'Mail in Atrium itself opens at once, comes in by itself and can be searched offline.'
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
          label={several ? `Add ${emails.length} mailboxes` : 'Add mailbox'}
          busyLabel={waiting ? 'Waiting for your browser…' : 'Checking…'}
          busy={busy}
          disabled={emails.length === 0 || !way}
        />
      }
    >
      <label className="mail-form-field">
        <span className="dlg-label">Email address</span>
        <textarea
          className="input dlg-textarea"
          data-autofocus
          rows={Math.min(6, Math.max(1, text.split('\n').length))}
          value={text}
          placeholder="name@example.com"
          spellCheck={false}
          onChange={(e) => {
            setText(e.target.value)
            setError(null)
          }}
          onKeyDown={(e) => {
            // Enter goes on, unless this is a list of several.
            if (e.key !== 'Enter' || e.shiftKey || text.includes('\n')) return
            e.preventDefault()
            e.currentTarget.form?.requestSubmit()
          }}
        />
        <span className="dlg-meta">
          Several Microsoft or web mailboxes at once? Paste one address per line.
        </span>
      </label>

      {emails.length > 0 && (
        <div className="mail-ways" role="radiogroup" aria-label="Kind of mailbox">
          {listed.map((w) => (
            <label key={w.provider} className="mail-way">
              <input
                type="radio"
                name="way"
                checked={way?.provider === w.provider}
                onChange={() => {
                  setPicked(w.provider)
                  setShared('')
                  setChoosing(false)
                  setError(null)
                }}
              />
              <span>
                <b>
                  {w.title}
                  {!several && !guessing && guessed === w.provider && (
                    <span className="label-chip">Fits this address</span>
                  )}
                </b>
                <span>{w.text}</span>
              </span>
            </label>
          ))}
        </div>
      )}
      {emails.length > 0 && listed.length < ways.length && (
        <button type="button" className="link-btn mail-way-more" onClick={() => setChoosing(true)}>
          Choose something else
        </button>
      )}

      {way?.provider === 'gmail' && (
        <>
          <p className="dlg-note">
            Google asks for an app password: 16 letters that only open your mail, and that you can
            withdraw at any time. It needs 2-step verification to be on.{' '}
            <a href={APP_PASSWORDS} target="_blank" rel="noreferrer">
              Make an app password <ExternalLink size={12} aria-hidden="true" />
            </a>
          </p>
          <label className="mail-form-field">
            <span className="dlg-label">App password</span>
            <input
              className="input"
              type="password"
              value={password}
              autoComplete="off"
              placeholder="abcd efgh ijkl mnop"
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        </>
      )}

      {way?.provider === 'imap' && (
        <>
          <label className="mail-form-field">
            <span className="dlg-label">Password</span>
            <input
              className="input"
              type="password"
              value={password}
              autoComplete="off"
              onChange={(e) => setPassword(e.target.value)}
            />
            {onOld ? (
              <span className="dlg-meta">
                The old servers take the normal password of your mail.
              </span>
            ) : guess?.app_password ? (
              <span className="dlg-meta">
                This provider wants an app password here, not your normal password.{' '}
                <a href={guess.app_password} target="_blank" rel="noreferrer">
                  Make an app password <ExternalLink size={12} aria-hidden="true" />
                </a>
                {guess.password_at && <span>{` You find it under: ${guess.password_at}.`}</span>}
              </span>
            ) : (
              <span className="dlg-meta">
                Some providers, such as iCloud, want a separate app password here.
              </span>
            )}
          </label>
          {elsewhere && [imap.host, smtp.host].some((h) => h.toLowerCase() === elsewhere) && (
            <p className="dlg-note">
              {`${elsewhere} is not of the same domain as this address, and it gets your password. Go on only if you know that your mail is there.`}
            </p>
          )}
          {guess?.old && (
            <p className="dlg-note">
              {onOld
                ? 'These are the old servers of your provider.'
                : 'Your provider is moving mailboxes to these servers. Is yours not moved yet? Then use the old ones.'}{' '}
              <button type="button" className="link-btn" onClick={switchServers}>
                {onOld ? 'Use the new servers' : 'Use the old servers'}
              </button>
            </p>
          )}
          {server('Incoming mail (IMAP)', imap, setImap, 'imap.example.com')}
          {server('Outgoing mail (SMTP)', smtp, setSmtp, 'smtp.example.com')}
          <label className="mail-form-field">
            <span className="dlg-label">Username (optional)</span>
            <input
              className="input"
              value={username}
              placeholder={first}
              spellCheck={false}
              onChange={(e) => setUsername(e.target.value)}
            />
          </label>
        </>
      )}

      {way?.provider === 'owa' && (
        <label className="mail-form-field">
          <span className="dlg-label">Address of the web mail</span>
          <input
            className="input"
            type="url"
            value={url}
            placeholder="https://mail.example.com/owa/"
            spellCheck={false}
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
      )}

      {way?.provider === 'microsoft' && (
        <p className="dlg-note" role="status">
          {waiting
            ? 'Finish signing in on the page in your browser. Atrium goes on by itself.'
            : 'Atrium opens the page of Microsoft in your browser. It never sees your password, and you can take the access back at Microsoft at any time.'}
        </p>
      )}
      {way?.provider === 'microsoft' && app && (app.own || !app.client_id) && (
        <label className="mail-form-field">
          <span className="dlg-label">Client ID of the app registration</span>
          <input
            className="input"
            value={clientId}
            placeholder="01234567-89ab-cdef-0123-456789abcdef"
            spellCheck={false}
            onChange={(e) => setClientId(e.target.value)}
          />
          <span className="dlg-meta">
            This version of Atrium has none built in. An administrator makes one at Microsoft Entra:
            a public app for desktop with http://localhost as its address.
          </span>
        </label>
      )}

      {(way?.provider === 'outlook' || way?.provider === 'microsoft') && signedIn.length > 0 && (
        <label className="mail-form-field">
          <span className="dlg-label">Sign-in</span>
          <select
            className="input select"
            value={shared}
            onChange={(e) => setShared(e.target.value)}
          >
            <option value="">Its own sign-in</option>
            {signedIn.map((b) => (
              <option key={b.id} value={b.id}>
                {`Shared mailbox, opens with ${b.name}`}
              </option>
            ))}
          </select>
          <span className="dlg-meta">
            A shared mailbox has no password of its own: it opens with the account that has access.
          </span>
        </label>
      )}

      {way && !several && (
        <label className="mail-form-field">
          <span className="dlg-label">Name (optional)</span>
          <input
            className="input"
            value={name}
            maxLength={60}
            placeholder="Work"
            onChange={(e) => setName(e.target.value)}
          />
          <span className="dlg-meta">Only you see this name.</span>
        </label>
      )}
      {way && !way.web && !several && (
        <label className="mail-form-field">
          <span className="dlg-label">Sender name (optional)</span>
          <input
            className="input"
            value={sender}
            maxLength={60}
            placeholder={first}
            onChange={(e) => setSender(e.target.value)}
          />
          <span className="dlg-meta">
            People you write to see this name. Leave it empty to show only your address.
          </span>
        </label>
      )}
    </Modal>
  )
}
