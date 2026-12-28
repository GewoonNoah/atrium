import {
  ArrowUpDown,
  Keyboard,
  Mail,
  MailOpen,
  PenLine,
  Search,
  type LucideIcon,
} from 'lucide-react'
import type { ComponentType } from 'react'
import { LoadFailed } from '@/components/LoadFailed'
import { usePhone } from '@/hooks/useNarrow'
import { later } from '@/lib/later'
import { useHome, type MailState } from '@/lib/home'
import { inAtrium } from '@/lib/mail'
import { showMailKey } from '@/lib/mailKeys'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import type { MailPageId } from '@/store/mail'
import { AskForMail } from './AskForMail'
import { BoxOverview } from './BoxOverview'
import { Composer } from './Composer'
import { mailActions } from './keys'
import { Mailboxes } from './Mailboxes'
import { MailList } from './MailList'
import { Reader } from './Reader'
import { WebMail } from './WebMail'

// Each page is a file of its own that loads when somebody opens it.
const PAGES: Record<MailPageId, ComponentType> = {
  today: later(() => import('./pages/Today').then((m) => m.default), LoadFailed),
  ready: later(() => import('./pages/Ready').then((m) => m.default), LoadFailed),
  snoozed: later(() => import('./pages/Snoozed').then((m) => m.default), LoadFailed),
  outbox: later(() => import('./pages/Outbox').then((m) => m.default), LoadFailed),
  waiting: later(() => import('./pages/Waiting').then((m) => m.default), LoadFailed),
  newsletters: later(() => import('./pages/Newsletters').then((m) => m.default), LoadFailed),
  rules: later(() => import('./pages/Rules').then((m) => m.default), LoadFailed),
  files: later(() => import('./pages/Files').then((m) => m.default), LoadFailed),
  texts: later(() => import('./pages/Texts').then((m) => m.default), LoadFailed),
}

export function MailPage() {
  const loaded = useStore((s) => s.mail.loaded)
  const none = useStore((s) => s.mail.boxes.length === 0)
  const web = useStore((s) => {
    const box = s.mail.boxes.find((b) => b.id === s.mail.view.mailbox)
    return box && !inAtrium(box, s.mail.view) ? box : null
  })
  const page = useStore((s) => s.mail.page)
  const openId = useStore((s) => s.mail.openId)
  const composing = useStore((s) => s.mail.composing)
  const phone = usePhone()
  const atBoxes = useStore((s) => s.mail.atBoxes) && phone

  const at = useHome((s) => s.mail)

  if (at === 'off' || (at !== 'here' && none)) return <Elsewhere at={at} />
  if (loaded && none) return <Welcome />
  if (atBoxes && !composing && !openId)
    return (
      <main className="mail">
        <BoxOverview />
      </main>
    )
  if (page) {
    const Current = PAGES[page]
    return (
      <main className="mail on-page">
        {!phone && <Mailboxes />}
        {composing ? (
          <Composer key={composing} id={composing} />
        ) : openId ? (
          <Reader key={openId} id={openId} />
        ) : (
          <Current />
        )}
      </main>
    )
  }
  return (
    <main className={`mail${openId || composing ? ' reading' : ''}${web ? ' has-web' : ''}`}>
      {!phone && <Mailboxes />}
      {web && !composing ? (
        <WebMail key={web.id} box={web} />
      ) : (
        <>
          {!web && <MailList />}
          {composing ? (
            <Composer key={composing} id={composing} />
          ) : openId ? (
            <Reader key={openId} id={openId} />
          ) : (
            <Nothing />
          )}
        </>
      )}
    </main>
  )
}

function Nothing() {
  // Beside an empty list there is nothing to choose, and that list already says why.
  const empty = useStore((s) => !s.mail.lists[s.mail.showing]?.ids.length)
  if (empty) return <section className="mail-reader" aria-hidden="true" />
  return (
    <section className="mail-reader">
      <div className="empty">
        <Mail size={36} strokeWidth={1.5} aria-hidden="true" />
        <h2>Pick a mail</h2>
        <Start />
      </div>
    </section>
  )
}

/** What you can do from here, each with its key: a click does the same. */
function Start() {
  const hotkeys = useStore((s) => s.prefs.hotkeys)
  const unread = useStore((s) =>
    s.mail.lists[s.mail.showing]?.ids.find((id) => s.mail.messages[id]?.unread),
  )
  const s = useStore.getState()
  const rows: { label: string; icon: LucideIcon; keys: string[]; run: () => void }[] = [
    {
      label: 'Go through your mail',
      icon: ArrowUpDown,
      keys: [showMailKey('next', hotkeys), showMailKey('previous', hotkeys)],
      run: () => s.moveMailCursor(1),
    },
    {
      label: 'Search mail',
      icon: Search,
      keys: [showMailKey('search', hotkeys)],
      run: () => mailActions.search(useStore.getState()),
    },
    {
      label: 'New mail',
      icon: PenLine,
      keys: [showMailKey('compose', hotkeys)],
      run: () => void s.startMail({}),
    },
    {
      label: 'Keyboard shortcuts',
      icon: Keyboard,
      keys: ['?'],
      run: () => s.openDialog({ type: 'shortcuts' }),
    },
  ]
  if (unread)
    rows.unshift({
      label: 'Open the first unread mail',
      icon: MailOpen,
      keys: [],
      run: () => s.openMessageMail(unread),
    })
  return (
    <div className="mail-start">
      {rows.map(({ label, icon: Icon, keys, run }) => (
        <button key={label} className="box-row" onClick={run}>
          <Icon size={16} aria-hidden="true" />
          <span>{label}</span>
          <span className="mail-start-keys" aria-hidden="true">
            {keys.filter(Boolean).map((key) => (
              <span key={key} className="kbd">
                {key}
              </span>
            ))}
          </span>
        </button>
      ))}
    </div>
  )
}

/** In a browser: why there is no mail yet. */
function Elsewhere({ at }: { at: Exclude<MailState, 'here'> }) {
  const ask = useHome((s) => s.ask)
  if (at === 'looking')
    return (
      <main className="mail">
        <div className="empty mail-welcome">
          <span className="spinner" role="status" aria-label="Looking for your computer" />
        </div>
      </main>
    )
  return (
    <main className="mail">
      <div className="empty mail-welcome">
        <Mail size={36} strokeWidth={1.5} aria-hidden="true" />
        {at === 'off' ? (
          <>
            <h2>
              {ask === 'waiting' ? 'Allow it on your computer' : 'Mail in the browser is off'}
            </h2>
            <p role="status">
              {ask === 'waiting'
                ? 'Atrium on your computer now asks whether mail may be in the browser. After your yes this page shows it by itself.'
                : ask === 'none'
                  ? 'Your computer has to allow it. Ask it from here, and choose “Allow” in Atrium on your computer.'
                  : ask === 'denied'
                    ? 'Your computer said no. You can ask again in 10 minutes, or turn it on there: Settings, Cloud and browser, “Mail in the browser too”.'
                    : 'Turn it on in Atrium on your computer: Settings, Cloud and browser, “Mail in the browser too”. This page then shows it by itself.'}
            </p>
            <AskForMail />
          </>
        ) : at === 'old' ? (
          <>
            <h2>Update Atrium on your computer</h2>
            <p>Your mail is on your computer, and its Atrium cannot show it here yet.</p>
          </>
        ) : (
          <>
            <h2>Your mail is on your computer</h2>
            <p>
              It cannot be reached right now. Turn it on and open Atrium, with “Open this computer
              elsewhere” on in Settings, Cloud and browser.
            </p>
          </>
        )}
      </div>
    </main>
  )
}

function Welcome() {
  return (
    <main className="mail">
      <div className="empty mail-welcome">
        <Mail size={36} strokeWidth={1.5} aria-hidden="true" />
        <h2>Your mail next to your chats</h2>
        <p>
          Add Outlook, Gmail or any other mailbox. Atrium talks to your mail provider directly:
          nothing goes through a server of ours.
        </p>
        {isWebVersion ? (
          <p>You add a mailbox in Atrium on your computer.</p>
        ) : (
          <button
            className="btn primary"
            onClick={() => useStore.getState().openDialog({ type: 'mail-add' })}
          >
            Add mailbox
          </button>
        )}
      </div>
    </main>
  )
}
