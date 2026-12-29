import { useEffect, useState } from 'react'
import type { T3Thread } from '@shared/ipc'
import { getClient } from '@/api/session'
import type { AgentAccess, AgentTrigger } from '@/api/types'
import { accountLabel } from '@/lib/accounts'
import { TRIGGER_WARNING } from '@/lib/agentAct'
import { td } from '@/lib/i18n'
import { networkInfo } from '@/lib/networks'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { Buttons, Modal, closeDialog, useAction, useConversationByKey } from './kit'

/** What gets the messages: a thread of T3 Code, or a project where one is started. */
type Target = { thread: string } | { project: string }

const same = (a: Target | null, b: Target): boolean => JSON.stringify(a) === JSON.stringify(b)

const targetOf = (t: AgentTrigger): Target =>
  t.thread ? { thread: t.thread } : { project: t.project ?? '' }

interface Found {
  triggers: AgentTrigger[]
  threads: T3Thread[]
  projects: { id: string; title: string }[]
  access: AgentAccess | null
}

/** What a chat does with the messages of AI agents: fold them, and let them start your own agent. */
export function AgentsDialog({ chatKey }: { chatKey: string }) {
  const conversation = useConversationByKey(chatKey)
  const hidden = useStore((s) => !!s.prefs.chats[chatKey]?.hideAgents)
  const [hide, setHide] = useState(hidden)
  const [found, setFound] = useState<Found | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const { busy, error, setError, run } = useAction()

  useEffect(() => {
    // What starts an agent belongs to the computer. The rest of this works in the browser too.
    if (isWebVersion) return setFound({ triggers: [], threads: [], projects: [], access: null })
    let alive = true
    const client = getClient()
    void Promise.all([
      client.agentTriggers().then((r) => r.triggers),
      (window.atrium?.t3Threads?.() ?? Promise.resolve([])).catch(() => []),
      client.voiceProjects().then(
        (r) => r.projects,
        () => [],
      ),
      client.agentAccess().catch(() => null),
    ])
      .then(([triggers, threads, projects, access]) => {
        if (alive) setFound({ triggers, threads: threads ?? [], projects, access })
      })
      .catch(() => {
        if (alive) setError('Could not load this. Close it and try again.')
      })
    return () => {
      alive = false
    }
  }, [setError])

  const chatIds = conversation?.chatIds ?? []
  // Several accounts can be one conversation, but a trigger listens to one of them.
  const chatId =
    picked ?? chatIds.find((id) => found?.triggers.some((t) => t.chat_id === id)) ?? chatIds[0]
  const trigger = found?.triggers.find((t) => t.chat_id === chatId) ?? null

  const [on, setOn] = useState<boolean | null>(null)
  const [task, setTask] = useState<string | null>(null)
  const [target, setTarget] = useState<Target | null>(null)
  const isOn = on ?? !!trigger
  const text = task ?? trigger?.task ?? ''
  const goal = target ?? (trigger ? targetOf(trigger) : null)

  // An agent that starts here can only answer when it may write as an agent.
  const answers =
    found?.access?.as_agent ?? !!conversation?.chats.find((c) => c.id === chatId)?.agents

  const save = (): void => {
    if (!chatId) return
    void run(async () => {
      const client = getClient()
      if (!isOn && trigger) await client.removeAgentTrigger(chatId)
      const changed =
        !trigger || trigger.paused || task !== null || (goal && !same(targetOf(trigger), goal))
      if (isOn && goal && changed)
        await client.saveAgentTrigger(chatId, { ...goal, task: text.trim() || undefined })
      if (hide !== hidden)
        useStore.getState().setChatPref(chatKey, { hideAgents: hide ? true : undefined })
      closeDialog()
    })
  }

  const usable = !!found && (found.projects.length > 0 || !!trigger)

  return (
    <Modal
      label="Agent messages"
      title="Agent messages"
      sub="Messages that an AI agent wrote as itself. On other apps they start with 🤖 Agent."
      width={500}
      onClose={closeDialog}
      onSubmit={save}
      busy={busy}
      error={error}
      foot={
        <Buttons
          onClose={closeDialog}
          label="Save"
          busy={busy}
          disabled={!found || (isOn && !goal)}
        />
      }
    >
      <label className="dlg-check">
        <input type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} />
        <span>Hide them in this chat, without notifications</span>
      </label>
      {!isWebVersion && (
        <label className="dlg-check">
          <input
            type="checkbox"
            checked={isOn}
            disabled={!usable}
            onChange={(e) => setOn(e.target.checked)}
          />
          <span>Send them to T3 Code</span>
        </label>
      )}
      {found && !usable && (
        <p className="dlg-meta">
          {isWebVersion
            ? 'You choose in Atrium on your computer whether they go to T3 Code.'
            : 'T3 Code is not on this computer, or has no projects yet.'}
        </p>
      )}
      <p className="dlg-meta">
        {isWebVersion
          ? 'Whether your own agent may send agent messages is one setting for all chats, in Atrium on your computer: Settings, AI and speech, Allow agent messages.'
          : 'Whether your own agent may send agent messages is one setting for all chats: Settings, AI and speech, Allow agent messages.'}
      </p>
      {found && isOn && (
        <>
          {trigger?.problem && <p className="dlg-note">{td(trigger.problem)}</p>}
          {chatIds.length > 1 && chatId && (
            <ChatChoice
              chatIds={chatIds}
              value={chatId}
              onChange={(id) => {
                setPicked(id)
                setOn(true)
                setTask(null)
                setTarget(null)
              }}
            />
          )}
          <label className="dlg-field">
            <span className="dlg-label">What should your agent do with them?</span>
            <textarea
              className="input dlg-textarea"
              rows={3}
              maxLength={2000}
              value={text}
              placeholder="Answer if you can find it in this project. Change nothing. Ask me when it needs a decision."
              onChange={(e) => setTask(e.target.value)}
            />
          </label>
          <div className="dlg-options">
            <span className="dlg-label">Conversation in T3 Code</span>
            <div role="radiogroup" aria-label="Conversation in T3 Code">
              <div className="t3-threads scroll">
                <Targets found={found} trigger={trigger} goal={goal} onPick={setTarget} />
              </div>
            </div>
          </div>
          <p className="dlg-note">{TRIGGER_WARNING}</p>
          {!answers && (
            <p className="dlg-note">
              Your agent cannot answer in the chat yet. Turn that on in Settings, AI and speech,
              Allow agent messages.
            </p>
          )}
          {(!found.access?.enabled || found.access.level === 'accounts') && (
            <p className="dlg-note">
              This works once agents may read your messages: Settings, AI and speech, Let AI agents
              use Atrium.
            </p>
          )}
        </>
      )}
    </Modal>
  )
}

function Targets({
  found,
  trigger,
  goal,
  onPick,
}: {
  found: Found
  trigger: AgentTrigger | null
  goal: Target | null
  onPick: (target: Target) => void
}) {
  const options = [
    ...found.projects.map((p) => ({
      target: { project: p.id } as Target,
      title: 'New thread',
      detail: p.title,
    })),
    ...found.threads.map((x) => ({
      target: { thread: x.id } as Target,
      title: x.title || 'Untitled',
      detail: x.project,
    })),
  ]
  // The chosen one can be too old for the list.
  if (trigger && !options.some((o) => same(o.target, targetOf(trigger))))
    options.unshift({ target: targetOf(trigger), title: trigger.target, detail: '' })
  return options.map((o) => (
    <label key={JSON.stringify(o.target)} className="t3-thread">
      <input
        type="radio"
        name="agent-target"
        checked={same(goal, o.target)}
        onChange={() => onPick(o.target)}
      />
      <span className="truncate">{o.title}</span>
      {o.detail && <span className="t3-project truncate">{o.detail}</span>}
    </label>
  ))
}

function ChatChoice({
  chatIds,
  value,
  onChange,
}: {
  chatIds: string[]
  value: string
  onChange: (chatId: string) => void
}) {
  const chats = useStore((s) => s.chats)
  const accounts = useStore((s) => s.accounts)
  const networks = useStore((s) => s.networks)
  return (
    <label className="dlg-field">
      <span className="dlg-label">Account</span>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
        {chatIds.map((id) => {
          const chat = chats[id]
          const account = chat && accounts[chat.account_id]
          return (
            <option key={id} value={id}>
              {[chat && networkInfo(networks, chat.network).name, account && accountLabel(account)]
                .filter(Boolean)
                .join(' · ')}
            </option>
          )
        })}
      </select>
    </label>
  )
}
