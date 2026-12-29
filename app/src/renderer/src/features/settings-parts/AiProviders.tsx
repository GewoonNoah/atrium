import { useEffect, useState, type ReactNode } from 'react'
import { bridgeError } from '@/lib/ai'
import { CLAUDE_CHOICES, lookForClaude, useClaude } from '@/lib/aiProvider'
import { serviceName } from '@/lib/ask'
import { useStore } from '@/store'
import { Problem, Row, Segmented, TextSetting } from './kit'

export const checkUrl = (v: string): string | null => {
  try {
    const u = new URL(v)
    return u.protocol === 'https:' || u.protocol === 'http:'
      ? null
      : 'Use an address that starts with https://'
  } catch {
    return 'That is not a web address. Example: https://api.openai.com/v1'
  }
}

/** Where the best known programs with models answer. */
const PROGRAMS = [
  { name: 'Ollama', url: 'http://localhost:11434/v1' },
  { name: 'LM Studio', url: 'http://localhost:1234/v1' },
]
const programOf = (url: string): string =>
  PROGRAMS.find((p) => p.url === url)?.name ?? serviceName(url)

interface Program {
  url: string
  models: string[]
}

/** A model in Ollama, LM Studio or another program on this computer or in its network. */
export function LocalModel({ children }: { children: ReactNode }) {
  const url = useStore((s) => s.prefs.aiLocalUrl)
  const model = useStore((s) => s.prefs.aiLocalModel)
  const [programs, setPrograms] = useState<Program[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [round, setRound] = useState(0)

  const pick = (from: string, name: string): void => {
    const { setPref } = useStore.getState()
    setPref('aiLocalUrl', from)
    setPref('aiLocalModel', name)
  }

  useEffect(() => {
    let live = true
    const known = PROGRAMS.map((p) => p.url)
    const look = async (at: string): Promise<Program[]> => {
      try {
        return [{ url: at, models: (await window.atrium?.aiModels(at)) ?? [] }]
      } catch (e) {
        // One of the two not being there is normal; an address that was typed has to work.
        if (live && !known.includes(at)) setProblem(bridgeError(e, 'The service did not answer.'))
        return []
      }
    }
    setProblem(null)
    setPrograms(null)
    void Promise.all([...new Set([...known, url])].map(look)).then((lists) => {
      if (!live) return
      const found = lists.flat()
      setPrograms(found)
      if (useStore.getState().prefs.aiLocalModel) return
      // The address that was typed goes first.
      const first =
        found.find((p) => p.url === url && p.models[0]) ?? found.find((p) => p.models[0])
      if (first?.models[0]) pick(first.url, first.models[0])
    })
    return () => {
      live = false
    }
  }, [url, round])

  const options = (programs ?? []).flatMap((p) => p.models.map((name) => ({ url: p.url, name })))
  const chosen = options.findIndex((o) => o.url === url && o.name === model)
  const empty = programs?.find((p) => p.models.length === 0)

  return (
    <>
      <Row
        id="ai-local"
        title="Model"
        hint="From Ollama, LM Studio or another program that works like the OpenAI API. With a model on this computer nothing you ask leaves it. A small model answers faster, a large one better."
        stacked
      >
        <div className="secret">
          {(options.length > 0 || model) && (
            <select
              className="select"
              aria-label="Model"
              value={chosen}
              onChange={(e) => {
                const next = options[Number(e.target.value)]
                if (next) pick(next.url, next.name)
              }}
            >
              {chosen < 0 && <option value={-1}>{model || 'Choose a model'}</option>}
              {options.map((o, i) => (
                <option key={`${o.url} ${o.name}`} value={i}>
                  {`${o.name} (${programOf(o.url)})`}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="btn"
            disabled={!programs}
            onClick={() => setRound((n) => n + 1)}
          >
            Look again
          </button>
        </div>
        {!programs ? (
          <span className="secret-state">Looking for models…</span>
        ) : options.length > 0 ? (
          model &&
          chosen < 0 && (
            <span className="secret-state">
              This model is not there now. Start its program, or choose another one.
            </span>
          )
        ) : empty ? (
          <span className="secret-state">
            {programOf(empty.url)} runs, but has no model yet. Get one in it and look again.
          </span>
        ) : (
          <span className="secret-state">
            No program with models found. Install Ollama or LM Studio, get a model in it, start it
            and look again.
          </span>
        )}
        {model && children}
      </Row>
      <TextSetting
        id="ai-local-url"
        title="Address"
        hint="Change this only for another program, or for a computer in your own network."
        value={url}
        validate={checkUrl}
        onCommit={(v) => pick(v, '')}
      />
      {problem && <Problem text={problem} />}
    </>
  )
}

const MODEL_NAMES = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus' }

/** The Claude Code that the person installed and signed in to. Atrium only asks it questions. */
export function ClaudeCode({ children }: { children: ReactNode }) {
  const state = useClaude((s) => s.state)
  const model = useStore((s) => s.prefs.claudeModel)
  const chosen = useStore((s) => s.prefs.claudeFolder)
  const [busy, setBusy] = useState(true)
  const [round, setRound] = useState(0)
  useEffect(() => {
    let live = true
    setBusy(true)
    lookForClaude(true)
      .catch(() => undefined)
      .finally(() => live && setBusy(false))
    return () => {
      live = false
    }
  }, [round, chosen])

  const folder = chosen || (state?.folder ?? '')
  const folders = state?.folders ?? []

  return (
    <>
      <Row
        id="ai-claude"
        title="Claude Code"
        hint="Atrium asks the Claude Code that you installed and signed in to yourself. It gets no tools and none of your files, and Atrium never sees your sign-in. What you ask goes to Anthropic and counts towards the limits of your plan."
        stacked
      >
        <span className="secret-state" role="status">
          {busy
            ? 'Looking for Claude Code…'
            : !state?.installed
              ? 'Claude Code is not on this computer. Install it, sign in there and check again.'
              : !state.signedIn
                ? 'Not signed in. Run “claude auth login” in a terminal and check again.'
                : state.plan
                  ? `Signed in, with your ${state.plan} plan`
                  : 'Signed in'}
        </span>
        {state?.signedIn ? (
          children
        ) : (
          <div className="secret">
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => setRound((n) => n + 1)}
            >
              Check again
            </button>
          </div>
        )}
      </Row>
      {(folders.length > 1 || (chosen !== '' && state !== null)) && (
        <Row
          id="ai-claude-folder"
          title="Sign-in of Claude Code"
          hint="You have more than one on this computer, each in its own folder. Choose which one Atrium uses."
        >
          <select
            className="select"
            aria-label="Sign-in of Claude Code"
            value={folder}
            onChange={(e) => useStore.getState().setPref('claudeFolder', e.target.value)}
          >
            {!folders.includes(folder) && (
              <option value={folder}>{folder || 'Another folder'}</option>
            )}
            {folders.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </Row>
      )}
      <Row
        id="ai-claude-model"
        title="Model"
        hint="Opus thinks best, Haiku is fastest. Suggestions while you write always use Haiku."
      >
        <Segmented
          label="Model"
          value={model}
          options={CLAUDE_CHOICES.map((value) => ({ value, label: MODEL_NAMES[value] }))}
          onChange={(v) => useStore.getState().setPref('claudeModel', v)}
        />
      </Row>
    </>
  )
}
