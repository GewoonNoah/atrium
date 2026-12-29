import { useEffect, useState } from 'react'
import type { AgentAct, AgentActEvent, AgentRequest } from '@/api/types'
import { TRIGGER_WARNING, actCopy, importWarning, nameList } from '@/lib/agentAct'
import { thenLines, whenLines } from '@/lib/chatRules'
import { repeatText } from '@/lib/invite'
import { networkInfo } from '@/lib/networks'
import { formatBuild, formatFileSize, formatSpan, releaseDate } from '@/lib/time'
import { useStore } from '@/store'
import { Modal, useAction } from './dialogs/kit'
import { describeWhen } from './dialogs/When'
import { WORK_STATUSES } from './dialogs/WorkStatusDialog'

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
    act.kind === 'edit' || act.kind === 'reschedule' || act.kind === 'topic'
      ? 'Now'
      : act.kind === 'send' || act.kind === 'schedule'
        ? 'Reply to'
        : null
  return (
    <>
      {act.chat_was && <Part label="Name on the network" text={act.chat_was} />}
      {act.from && <Part label="From" text={act.from} />}
      {act.was && <Part label={wasLabel ?? 'Message'} text={act.was} quiet />}
      {act.as_agent && <Part label="Shown as" text="🤖 Agent" />}
      {act.kind === 'trigger' && act.name && <Part label="T3 Code" text={act.name} />}
      {act.file && (
        <Part
          label="File"
          text={act.size ? `${act.file} (${formatFileSize(act.size)})` : act.file}
        />
      )}
      {act.view_once && <Part label="View once" text="They can open it one time" />}
      {act.picture && <img className="agent-picture" src={act.picture} alt="" />}
      {act.kind === 'location' && act.name && <Part label="Place" text={act.name} />}
      {(act.kind === 'work_status' || act.kind === 'join') && act.name && (
        <Part label="Account" text={act.name} />
      )}
      {act.event_was && <EventParts event={act.event_was} label={act.event ? 'Now' : null} quiet />}
      {act.event && <EventParts event={act.event} label={act.event_was ? 'New' : null} />}
      {act.rule && <RuleParts rule={act.rule} />}
      {act.work_status && <StatusParts status={act.work_status} />}
      {act.text && !inTitle && (
        <Part
          label={
            act.kind === 'trigger'
              ? 'Task'
              : act.kind === 'edit' ||
                  ((act.kind === 'reschedule' || act.kind === 'topic') && act.was)
                ? 'New'
                : null
          }
          text={act.text}
        />
      )}
      {act.mentions && <Part label="Mentions" text={nameList(act.mentions)} />}
      {act.kind === 'trigger' && <p className="dlg-note">{TRIGGER_WARNING}</p>}
      {act.kind === 'import_history' && (
        <p className="dlg-note">{importWarning(!!act.ask_phone)}</p>
      )}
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

const REPEATS = {
  day: 'Every day',
  week: 'Every week',
  month: 'Every month',
  year: 'Every year',
  never: 'No longer',
}

/** Everything that goes to the calendar, so nothing in it can come as a surprise. */
function EventParts({
  event: e,
  label,
  quiet,
}: {
  event: AgentActEvent
  label: string | null
  quiet?: boolean
}) {
  return (
    <>
      <Part label={label} text={e.title || 'Untitled'} quiet={quiet} />
      <Part label="Calendar" text={e.calendar} quiet={quiet} />
      {e.day && <Part label="Day" text={releaseDate(e.day)} quiet={quiet} />}
      {e.last_day && e.last_day !== e.day && (
        <Part label="Last day" text={releaseDate(e.last_day)} quiet={quiet} />
      )}
      {/* With the whole date: an event can be in the past. */}
      {e.start ? <Part label="Starts" text={formatBuild(e.start)} quiet={quiet} /> : null}
      {e.end ? <Part label="Ends" text={formatBuild(e.end)} quiet={quiet} /> : null}
      {(e.rule || e.repeat) && (
        <Part
          label="Repeats"
          text={e.rule ? repeatText(e.rule) : REPEATS[e.repeat!]}
          quiet={quiet}
        />
      )}
      {e.place && <Part label="Place" text={e.place} quiet={quiet} />}
      {e.link && <Part label="Link to join" text={e.link} quiet={quiet} />}
      {e.notes && <Part label="Notes" text={e.notes} quiet={quiet} />}
      {e.guests ? <Part label="Guests" text={String(e.guests)} quiet={quiet} /> : null}
    </>
  )
}

function RuleParts({ rule }: { rule: NonNullable<AgentAct['rule']> }) {
  const networks = useStore((s) => s.networks)
  const labels = useStore((s) => s.labels)
  const when = whenLines(rule.when, networks)
  return (
    <>
      <Part label="When a message comes in" text={when.join('\n') || 'Always'} />
      <Part label="Then" text={thenLines(rule.then, labels, rule.stop).join('\n')} />
      {!rule.enabled && <p className="dlg-note">This rule is off.</p>}
    </>
  )
}

function StatusParts({ status }: { status: NonNullable<AgentAct['work_status']> }) {
  const { availability, note, away } = status
  return (
    <>
      {availability && (
        <Part
          label="Status"
          text={WORK_STATUSES.find((c) => c.value === availability)?.label ?? availability}
        />
      )}
      {typeof note === 'string' && <Part label="Status message" text={note || 'None'} />}
      {away && <Part label="Automatic replies" text={away.on ? away.text : 'Off'} />}
      {away?.on && away.outside && (
        <Part label="Answer for people outside your organisation" text={away.outside} />
      )}
      {away?.on && away.from ? <Part label="From" text={formatBuild(away.from)} /> : null}
      {away?.on && away.until ? <Part label="Until" text={formatBuild(away.until)} /> : null}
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
