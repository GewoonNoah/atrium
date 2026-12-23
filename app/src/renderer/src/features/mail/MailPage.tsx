import { Mail, PenLine } from 'lucide-react'
import { lazy, Suspense } from 'react'
import { useStore } from '@/store'
import type { MailPageId } from '@/store/mail'
import { Composer } from './Composer'
import { Mailboxes } from './Mailboxes'
import { MailList } from './MailList'
import { Reader } from './Reader'
import { WebMail } from './WebMail'

// Each page is a file of its own that loads when somebody opens it.
const PAGES: Record<MailPageId, ReturnType<typeof lazy>> = {
  today: lazy(() => import('./pages/Today')),
  ready: lazy(() => import('./pages/Ready')),
  snoozed: lazy(() => import('./pages/Snoozed')),
  outbox: lazy(() => import('./pages/Outbox')),
  waiting: lazy(() => import('./pages/Waiting')),
  newsletters: lazy(() => import('./pages/Newsletters')),
  rules: lazy(() => import('./pages/Rules')),
  files: lazy(() => import('./pages/Files')),
  texts: lazy(() => import('./pages/Texts')),
}

export function MailPage() {
  const loaded = useStore((s) => s.mail.loaded)
  const none = useStore((s) => s.mail.boxes.length === 0)
  const web = useStore((s) => {
    const box = s.mail.boxes.find((b) => b.id === s.mail.view.mailbox)
    return box?.kind === 'web' ? box : null
  })
  const page = useStore((s) => s.mail.page)
  const openId = useStore((s) => s.mail.openId)
  const composing = useStore((s) => s.mail.composing)

  if (loaded && none) return <Welcome />
  if (page) {
    const Current = PAGES[page]
    return (
      <main className="mail on-page">
        <Mailboxes />
        {composing ? (
          <Composer key={composing} id={composing} />
        ) : openId ? (
          <Reader key={openId} id={openId} />
        ) : (
          <Suspense fallback={<section className="mail-page" />}>
            <Current />
          </Suspense>
        )}
      </main>
    )
  }
  return (
    <main className={`mail${openId || composing ? ' reading' : ''}${web ? ' has-web' : ''}`}>
      <Mailboxes />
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
        <h2>No mail open</h2>
        <p>Choose a mail on the left, or press J and K to go through them.</p>
        <button className="btn" onClick={() => useStore.getState().startMail({})}>
          <PenLine size={15} aria-hidden="true" /> New mail
        </button>
      </div>
    </section>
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
        <button
          className="btn primary"
          onClick={() => useStore.getState().openDialog({ type: 'mail-add' })}
        >
          Add mailbox
        </button>
      </div>
    </main>
  )
}
