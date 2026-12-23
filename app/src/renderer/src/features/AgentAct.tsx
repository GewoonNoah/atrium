import { useEffect, useState } from 'react'
import type { AgentAct, AgentRequest } from '@/api/types'
import { TRIGGER_WARNING, actCopy, nameList } from '@/lib/agentAct'
import { networkInfo } from '@/lib/networks'
import { formatSpan } from '@/lib/time'
import { useStore } from '@/store'
import { Modal, useAction } from './dialogs/kit'
import { describeWhen } from './dialogs/When'

/** The question can appear while the person types: its button works after this. */
const CALM_MS = 600

/** Shows exactly what an AI agent wants to send or change, and asks for a yes. */
export function ActQuestion({ request, act }: { request: AgentRequest; act: AgentAct }) {
  const { answerAgent } = useStore.getState()
  const waiting = useStore((s) => s.agentRequests.filter((r) => r.status === 'waiting').length)
  const network = useStore((s) => (act.network ? networkInfo(s.networks, act.network).name : ''))
  const [calm, setCalm] = useState(false)
  const { busy, error, run } = useAction()
  const copy = actCopy(act)

  useEffect(() => {
    const timer = setTimeout(() => setCalm(true), CALM_MS)
    return () => clearTimeout(timer)
  }, [])

  const answer = (status: 'accepted' | 'declined') => (): void => {
    if (calm) void run(async () => void (await answerAgent(request, status)))
  }

  return (
    <Modal
      label={copy.title}
      title={copy.title}
      sub={
        network
          ? `Your AI agent asks this. It goes through ${network}.`
          : 'Your AI agent asks this.'
      }
      width={440}
      onClose={answer('declined')}
      onSubmit={answer('accepted')}
      busy={busy}
      error={error}
      foot={
        <>
          {waiting > 1 && <span className="agent-more">{waiting - 1} more after this</span>}
          <button
            type="button"
            className="btn"
            disabled={busy || !calm}
            onClick={answer('declined')}
          >
            Not now
          </button>
          <button
            type="submit"
            className={`btn ${copy.danger ? 'danger solid' : 'primary'}`}
            disabled={busy || !calm}
          >
            {copy.button}
          </button>
        </>
      }
    >
      {/* The focus starts here and not on a button, so a key press never answers by accident. */}
      <div
        className="agent-act"
        tabIndex={0}
        data-autofocus=""
        role="group"
        aria-label={copy.title}
      >
        <ActDetails act={act} />
      </div>
    </Modal>
  )
}

function ActDetails({ act }: { act: AgentAct }) {
  const inTitle = act.kind === 'react' || act.kind === 'unreact'
  const wasLabel =
    act.kind === 'edit' || act.kind === 'reschedule'
      ? 'Now'
      : act.kind === 'send' || act.kind === 'schedule'
        ? 'Reply to'
        : null
  return (
    <>
      {act.from && <Part label="From" text={act.from} />}
      {act.was && <Part label={wasLabel ?? 'Message'} text={act.was} quiet />}
      {act.as_agent && <Part label="Shown as" text="🤖 Agent" />}
      {act.kind === 'trigger' && act.name && <Part label="T3 Code" text={act.name} />}
      {act.file && <Part label="File" text={act.file} />}
      {act.kind === 'location' && act.name && <Part label="Place" text={act.name} />}
      {act.text && !inTitle && (
        <Part
          label={
            act.kind === 'trigger'
              ? 'Task'
              : act.kind === 'edit' || (act.kind === 'reschedule' && act.was)
                ? 'New'
                : null
          }
          text={act.text}
        />
      )}
      {act.kind === 'trigger' && <p className="dlg-note">{TRIGGER_WARNING}</p>}
      {act.at ? <Part label="When" text={describeWhen(act.at, Date.now())} /> : null}
      {act.kind === 'create_group' && act.people && (
        <Part label="People" text={nameList(act.people)} />
      )}
      {act.kind === 'disappearing' && act.seconds ? (
        <Part label="After" text={formatSpan(act.seconds * 1000)} />
      ) : null}
    </>
  )
}

function Part({ label, text, quiet }: { label: string | null; text: string; quiet?: boolean }) {
  return (
    <div className={`agent-part${quiet ? ' quiet' : ''}`}>
      {label && <b>{label}</b>}
      <p dir="auto">{text}</p>
    </div>
  )
}
