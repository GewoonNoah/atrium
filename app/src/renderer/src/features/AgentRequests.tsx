import { useEffect } from 'react'
import type { CalendarProvider } from '@/api/calendar'
import type { AgentRequest } from '@/api/types'
import { actCopy } from '@/lib/agentAct'
import { networkInfo } from '@/lib/networks'
import { busyHere } from '@/lib/front'
import { later } from '@/lib/later'
import { notify } from '@/lib/notify'
import { useStore } from '@/store'
import { Modal, useAction } from './dialogs/kit'
import { mailQuestionTitle } from './mail/questionTitle'

const ActQuestion = later(() => import('./AgentAct').then((m) => m.ActQuestion))
const MailQuestion = later(() => import('./mail/MailQuestion').then((m) => m.MailQuestion))

const CALENDARS: Record<CalendarProvider, string> = {
  infaris: 'Calendar by Infaris',
  google: 'Google',
  microsoft: 'Microsoft',
  icloud: 'iCloud',
  caldav: 'a CalDAV server',
  feed: 'an iCal address',
}

const calendarTitle = (r: AgentRequest | undefined): string | null =>
  r?.calendar ? `Connect a calendar from ${CALENDARS[r.calendar.provider]}?` : null

/** Asks the person about what an AI agent wants, one question at a time. */
export function AgentRequests() {
  const request = useStore((s) => s.agentRequests.find((r) => r.status === 'waiting'))
  // Never on top of something the person is doing.
  const busy = useStore(
    (s) => !s.loaded || s.dialog !== null || s.login.network !== null || s.agentLogin !== null,
  )
  const name = useStore((s) => (request ? networkInfo(s.networks, request.network).name : ''))
  const id = request?.id
  const action = request?.action
  const mail = request?.action.startsWith('mail_') ? mailQuestionTitle(request) : null
  const calendar = calendarTitle(request)
  const act = request?.act
  const preview = useStore((s) => s.prefs.notificationPreview)

  useEffect(() => {
    if (!id || busyHere()) return
    notify({
      title: 'Your AI agent has a question',
      body:
        mail ??
        calendar ??
        (action === 'act'
          ? act && preview
            ? actCopy(act).title
            : 'It wants to do something for you.'
          : action === 'move'
            ? 'Bring your accounts over?'
            : action === 'remove'
              ? `Remove a ${name} account?`
              : `Add a ${name} account?`),
      chatId: '',
    })
  }, [id, action, act, preview, name, mail, calendar])

  if (!request || busy) return null
  if (mail) return <MailQuestion key={request.id} request={request} />
  if (request.act) return <ActQuestion key={request.id} request={request} act={request.act} />
  return <Question key={request.id} request={request} name={name} />
}

function Question({ request, name }: { request: AgentRequest; name: string }) {
  const { acceptAgentLogin, answerAgent, removeAccount, showToast } = useStore.getState()
  const account = useStore((s) => (request.account_id ? s.accounts[request.account_id] : undefined))
  const { busy, error, run } = useAction()
  const remove = request.action === 'remove'
  const who = account?.custom_name || account?.display_name || account?.handle
  const count = request.accounts?.length ?? 0
  const calendar = calendarTitle(request)
  const title =
    calendar ??
    (remove
      ? `Remove this ${name} account?`
      : request.action === 'move'
        ? 'Bring your accounts over?'
        : `Add a ${name} account?`)
  const text = calendar
    ? 'Your AI agent asks for this. You sign in yourself; the agent does not see your password. What agents may do with your calendar stays as you chose it in Settings.'
    : remove
      ? `Your AI agent asks to remove ${who ?? 'this account'}. Atrium signs out and deletes its chats from this computer. Your messages stay on ${name} itself.`
      : `${
          request.source === 'beeper'
            ? 'Your AI agent asks to connect the accounts you have in Beeper. Atrium reads that list after you approve it in Beeper.'
            : request.action === 'move'
              ? `Your AI agent asks to connect ${count} ${count === 1 ? 'account' : 'accounts'}. You can change the list first.`
              : 'Your AI agent asks for this.'
        } You sign in here in Atrium. The agent does not see your passwords or codes.`

  const yes = (): void =>
    void run(async () => {
      if (!remove) return acceptAgentLogin(request)
      if (request.account_id) await removeAccount(request.account_id)
      await answerAgent(request, 'done')
      showToast(`Removed ${who ?? `the ${name} account`}`, { tone: 'done' })
    })
  const no = (): void => {
    void run(async () => void (await answerAgent(request, 'declined')))
  }

  return (
    <Modal
      label={title}
      title={title}
      sub={text}
      width={420}
      onClose={no}
      onSubmit={yes}
      busy={busy}
      error={error}
      foot={
        <>
          <button
            type="button"
            className="btn"
            data-autofocus={remove ? '' : undefined}
            disabled={busy}
            onClick={no}
          >
            Not now
          </button>
          <button
            type="submit"
            className={`btn ${remove ? 'danger solid' : 'primary'}`}
            data-autofocus={remove ? undefined : ''}
            disabled={busy}
          >
            {remove ? 'Remove account' : 'Continue'}
          </button>
        </>
      }
    >
      {null}
    </Modal>
  )
}
