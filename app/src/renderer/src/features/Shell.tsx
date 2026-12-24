import { useEffect } from 'react'
import { LoadFailed } from '@/components/LoadFailed'
import { useActiveConversation } from '@/hooks/useConversations'
import { later } from '@/lib/later'
import { usePhone } from '@/hooks/useNarrow'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { mailBeside } from '@/store/selectors'
import { Conversation } from './Conversation'
import { Inbox } from './Inbox'
import { OnComputerOnly } from './OnComputerOnly'
import { Rail } from './Rail'
import { SampleBanner, SampleOnly } from './Sample'
import { useOtherComputer } from './sync/elsewhere'

const Settings = later(() => import('./Settings').then((m) => m.Settings), LoadFailed)
const AddAccount = later(() => import('./AddAccount').then((m) => m.AddAccount), LoadFailed)
const MoveAccounts = later(() => import('./MoveAccounts').then((m) => m.MoveAccounts), LoadFailed)
const StatusPage = later(() => import('./Status').then((m) => m.StatusPage), LoadFailed)
const StatsPage = later(() => import('./stats/StatsPage').then((m) => m.StatsPage), LoadFailed)
const TodayPage = later(() => import('./TodayPage').then((m) => m.TodayPage), LoadFailed)
const AllFiles = later(() => import('./AllFiles').then((m) => m.AllFiles), LoadFailed)
const CallsPage = later(() => import('./CallsPage').then((m) => m.CallsPage), LoadFailed)
const AskPage = later(() => import('./AskPage').then((m) => m.AskPage), LoadFailed)
const MailPage = later(() => import('./mail/MailPage').then((m) => m.MailPage), LoadFailed)
const InboxMail = later(() => import('./mail/InboxMail').then((m) => m.InboxMail), LoadFailed)

/** The drag area at the top of the window. A window that shows one chat names it here. */
export function TitleBar() {
  const solo = useStore((s) => s.soloKey !== null)
  const active = useActiveConversation()
  const title = solo ? active?.title : undefined
  useEffect(() => {
    document.title = title ? `${title} · Atrium` : 'Atrium'
  }, [title])
  return (
    <div className="titlebar">
      {title && <span className="titlebar-title truncate">{title}</span>}
    </div>
  )
}

export function Shell() {
  const view = useStore((s) => s.view)
  const status = useStore((s) => s.coreStatus)
  const agentLogin = useStore((s) => s.agentLogin?.id)
  const elsewhere = useOtherComputer()
  const sample = useStore((s) => s.sample)
  const finding = useStore((s) => s.side?.type === 'find')
  const phone = usePhone()
  // On a phone the list waits behind the chat, so there is nothing to hide.
  const wide = useStore((s) => s.inboxHidden && s.activeKey !== null) && !phone
  const mailOpen = useStore(mailBeside)
  const chatOpen = useStore((s) => s.view === 'inbox' && !!s.activeKey) || mailOpen
  const firstRun = useStore((s) => s.loaded && Object.keys(s.accounts).length === 0)
  const classes = [
    'shell',
    finding && 'find-open',
    chatOpen && 'chat-open',
    firstRun && 'first-run',
  ]
  return (
    <>
      {status !== 'ready' && (
        <div className="banner" role="status">
          <span className="spinner" /> The core stopped and is starting again. Your messages are
          safe.
        </div>
      )}
      <SampleBanner />
      <div className={classes.filter(Boolean).join(' ')}>
        <Rail />
        {sample && (view === 'add-account' || view === 'move-accounts') ? (
          <main className="stage">
            <SampleOnly />
          </main>
        ) : (elsewhere && view === 'add-account') ||
          ((elsewhere || isWebVersion) && view === 'move-accounts') ? (
          <OnComputerOnly />
        ) : view === 'add-account' ? (
          <AddAccount key={agentLogin} />
        ) : view === 'move-accounts' ? (
          <MoveAccounts key={agentLogin} />
        ) : view === 'settings' ? (
          <Settings />
        ) : view === 'mail' ? (
          <MailPage />
        ) : view === 'today' ? (
          <TodayPage />
        ) : view === 'files' ? (
          <AllFiles />
        ) : view === 'calls' ? (
          <CallsPage />
        ) : view === 'ask' ? (
          <AskPage />
        ) : view === 'status' ? (
          <StatusPage />
        ) : view === 'stats' ? (
          <StatsPage />
        ) : (
          <>
            {!wide && <Inbox />}
            {mailOpen ? <InboxMail /> : <Conversation />}
          </>
        )}
      </div>
    </>
  )
}
