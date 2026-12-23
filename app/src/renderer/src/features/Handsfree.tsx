import { ChevronDown, ChevronUp, Mic, Send, Settings, X } from 'lucide-react'
import { useState, type CSSProperties } from 'react'
import type { VoiceJob } from '@/api/types'
import { lendWindow, useHands, type Phase } from '@/lib/handsfree'
import { keysOf, showCombo } from '@/lib/hotkeys'
import { td } from '@/lib/i18n'
import { useStore } from '@/store'
import { voiceWindow } from './voiceCommands'

lendWindow(voiceWindow)

const PHASES: Record<Phase, string> = {
  off: 'Off',
  ready: 'Waiting for news',
  listening: 'Listening…',
  thinking: 'One moment…',
  speaking: 'Speaking',
}

const STATES: Record<VoiceJob['state'], string> = {
  starting: 'Starting',
  running: 'Working',
  waiting: 'Waits for you',
  done: 'Done',
  failed: 'Stopped',
}

/** The panel while hands-free is on: what it hears and says, and what agents are doing. */
export function Handsfree() {
  const on = useHands((h) => h.on)
  return on ? <Panel /> : null
}

function Panel() {
  const { phase, you, say, ask, problem, everywhere, jobs } = useHands()
  const wake = useHands((h) => h.choices.wake)
  const keys = useStore((s) => keysOf('handsfree', s.prefs.hotkeys))
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const { talk, toggle, send } = useHands.getState()
  const nl = useHands((h) => h.language) === 'nl'
  const state = phase === 'ready' && wake ? 'Say “Atrium”' : PHASES[phase]
  const shown = open
    ? jobs.slice(0, 8)
    : jobs.filter((j) => !j.heard || j.state === 'waiting').slice(0, 2)

  return (
    <aside className="hands" aria-label="Hands-free" data-phase={phase}>
      <div className="hands-top">
        <button
          type="button"
          className="hands-orb"
          aria-label={phase === 'listening' ? 'I am done talking' : 'Talk'}
          title={keys ? showCombo(everywhere ? 'mod+shift+space' : keys) : undefined}
          onClick={talk}
        >
          <Orb />
          <Mic size={18} aria-hidden="true" />
        </button>
        <div className="hands-text">
          <b role="status">{state}</b>
          {you && <span className="hands-you">{you}</span>}
        </div>
        <button
          type="button"
          className="icon-btn small"
          aria-label="Hands-free settings"
          title="Hands-free settings"
          onClick={() => useStore.getState().openSettings('handsfree')}
        >
          <Settings size={14} />
        </button>
        <button
          type="button"
          className="icon-btn small"
          aria-label="Turn off hands-free"
          title="Turn off hands-free"
          onClick={toggle}
        >
          <X size={14} />
        </button>
      </div>
      {say && <p className="hands-say">{say}</p>}
      {problem && (
        <p className="hands-problem" role="alert">
          {td(problem)}
        </p>
      )}
      {ask === 'yes' && (
        <div className="hands-actions">
          <button type="button" className="btn" onClick={() => send(nl ? 'nee' : 'no')}>
            No
          </button>
          <button type="button" className="btn primary" onClick={() => send(nl ? 'ja' : 'yes')}>
            Yes
          </button>
        </div>
      )}
      <form
        className="hands-type"
        onSubmit={(e) => {
          e.preventDefault()
          if (!text.trim()) return
          send(text.trim())
          setText('')
        }}
      >
        <input
          className="input"
          value={text}
          maxLength={2000}
          placeholder="Or type what you want"
          aria-label="Or type what you want"
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="icon-btn" aria-label="Send" disabled={!text.trim()}>
          <Send size={15} />
        </button>
      </form>
      {jobs.length > 0 && (
        <button
          type="button"
          className="hands-more"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          T3 Code
          {open ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
        </button>
      )}
      {shown.length > 0 && (
        <ul className="hands-jobs">
          {shown.map((job) => (
            <Job key={job.id} job={job} nl={nl} />
          ))}
        </ul>
      )}
    </aside>
  )
}

/** On its own: the level changes twenty times a second. */
function Orb() {
  const level = useHands((h) => h.level)
  return <span style={{ '--level': level } as CSSProperties} />
}

function Job({ job, nl }: { job: VoiceJob; nl: boolean }) {
  const { send, removeJob } = useHands.getState()
  const asked = job.state === 'waiting' ? (job.questions ?? []) : []
  const options = (asked.length === 1 && asked[0]?.options) || []
  return (
    <li data-state={job.state}>
      <div>
        <b className="truncate">{job.chat_title || job.ask}</b>
        <span>
          {STATES[job.state]} · {job.project}
        </span>
      </div>
      {(job.short || job.error) && (
        <p>{job.error ? td(job.error) : (job.short ?? '').replace(/\*\*|`/g, '')}</p>
      )}
      {options.length > 0 && (
        <div className="hands-options">
          {options.map((o) => (
            <button
              key={o.label}
              type="button"
              className="btn"
              title={o.about}
              onClick={() => send(o.label, job.id)}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}
      <div className="hands-actions">
        {job.state !== 'starting' && job.state !== 'running' && (
          <button type="button" className="btn" onClick={() => removeJob(job.id)}>
            Remove
          </button>
        )}
        {job.state === 'done' && job.chat_title && (
          <button
            type="button"
            className="btn primary"
            onClick={() => send(nl ? 'stuur dit terug' : 'send this back', job.id)}
          >
            Send to {job.chat_title}
          </button>
        )}
      </div>
    </li>
  )
}
