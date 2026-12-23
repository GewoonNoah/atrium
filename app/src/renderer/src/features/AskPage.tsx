import { ArrowUp, Sparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Message } from '@/api/types'
import { useNow } from '@/hooks/useNow'
import {
  askMessages,
  isLocalService,
  MAX_SENT,
  NothingFound,
  pieces,
  serviceName,
  type Answer,
} from '@/lib/ask'
import { displayName } from '@/lib/files'
import { formatRelative } from '@/lib/time'
import { wordsOf as saidIn } from '@/lib/voiceText'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { useAiReady } from './chatActions'
import { errorMessage } from './dialogs/kit'
import { useAiUrl } from '@/lib/helper'

type State =
  | { step: 'idle' }
  | { step: 'search' }
  | { step: 'answer' }
  | { step: 'done'; answer: Answer }
  | { step: 'none' }
  | { step: 'error'; text: string }

/** A question about everything people wrote, answered with links to the messages. */
export function AskPage() {
  const url = useAiUrl()
  const within = useStore((s) => s.askIn)
  const { openSettings } = useStore.getState()
  const local = isLocalService(url)
  const ready = useAiReady()
  const [question, setQuestion] = useState('')
  const [asked, setAsked] = useState('')
  const [state, setState] = useState<State>({ step: 'idle' })
  const field = useRef<HTMLTextAreaElement>(null)
  // An answer to an earlier question must not land under a new one.
  const turn = useRef(0)
  useEffect(() => {
    field.current?.focus()
    return () => {
      turn.current += 1
    }
  }, [])

  const busy = state.step === 'search' || state.step === 'answer'
  const ask = (): void => {
    const text = question.trim()
    if (!text || busy) return
    const mine = ++turn.current
    const show = (next: State): void => {
      if (turn.current === mine) setState(next)
    }
    setAsked(text)
    show({ step: 'search' })
    askMessages(text, { chatIds: within?.chatIds, onStep: (step) => show({ step }) }).then(
      (answer) => show({ step: 'done', answer }),
      (e: unknown) =>
        show(
          e instanceof NothingFound ? { step: 'none' } : { step: 'error', text: errorMessage(e) },
        ),
    )
  }

  if (isWebVersion ? !ready : !window.atrium)
    return (
      <main className="page ask-page">
        <div className="empty">
          <h2>Ask your messages</h2>
          <p>
            Your computer asks your AI service. That needs Atrium open on it, with an AI service in
            its settings.
          </p>
        </div>
      </main>
    )
  return (
    <main className="page ask-page scroll">
      <div className="ask-in">
        <header>
          <h1>Ask your messages</h1>
          <p>
            {within
              ? `About ${displayName(within.title)}, with links to the messages it comes from.`
              : 'An answer from everything in your chats, with links to the messages it comes from.'}{' '}
            {within && (
              <button
                type="button"
                className="link-btn"
                onClick={() => useStore.setState({ askIn: null })}
              >
                Ask about all chats
              </button>
            )}
          </p>
        </header>
        {!ready ? (
          <div className="ask-setup">
            <Sparkles size={20} aria-hidden="true" />
            <p>
              This needs an AI service. Add a key in the settings, or use a model on your own
              computer, such as Ollama: then nothing leaves it.
            </p>
            <button type="button" className="btn primary" onClick={() => openSettings('extras')}>
              Set up AI
            </button>
          </div>
        ) : (
          <>
            <form
              className="ask-field"
              onSubmit={(e) => {
                e.preventDefault()
                ask()
              }}
            >
              <textarea
                ref={field}
                value={question}
                rows={2}
                maxLength={1000}
                placeholder="What did we agree about the move?"
                aria-label="Your question"
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
                  e.preventDefault()
                  ask()
                }}
              />
              <button
                type="submit"
                className="btn primary"
                aria-label="Ask"
                disabled={busy || !question.trim()}
              >
                <ArrowUp size={17} aria-hidden="true" />
              </button>
            </form>
            <p className="fine">
              {local
                ? 'Your messages are searched on this computer, and the AI service runs here too: nothing leaves it.'
                : `Your messages are searched on this computer. Your question and at most ${MAX_SENT} messages that fit it then go to ${serviceName(url)}.`}
            </p>
            <Result state={state} asked={asked} />
          </>
        )}
      </div>
    </main>
  )
}

function Result({ state, asked }: { state: State; asked: string }) {
  if (state.step === 'idle') return null
  return (
    <section className="ask-result" aria-live="polite">
      <h2>{asked}</h2>
      {state.step === 'search' || state.step === 'answer' ? (
        <p className="ask-busy" role="status">
          <span className="spinner" aria-hidden="true" />
          {state.step === 'search' ? 'Looking through your messages…' : 'Reading what was found…'}
        </p>
      ) : state.step === 'none' ? (
        <p>Nothing in your messages is about this. Try other words.</p>
      ) : state.step === 'error' ? (
        <p role="alert">{state.text}</p>
      ) : (
        <Answered answer={state.answer} />
      )}
    </section>
  )
}

const open = (message: Message): void => void useStore.getState().openMessage(message)

function Answered({ answer }: { answer: Answer }) {
  const now = useNow()
  const parts = pieces(answer)
  const named = new Map(
    parts.flatMap((p) => (typeof p === 'string' ? [] : [[p.n, p.message] as const])),
  )
  return (
    <>
      <p className="ask-text">
        {parts.map((p, i) =>
          typeof p === 'string' ? (
            p
          ) : (
            <button
              key={i}
              type="button"
              className="ask-ref"
              aria-label={`Message ${p.n}, from ${displayName(p.message.sender.name)}`}
              onClick={() => open(p.message)}
            >
              {p.n}
            </button>
          ),
        )}
      </p>
      {named.size > 0 && (
        <ul className="ask-sources" aria-label="Messages it comes from">
          {[...named].map(([n, m]) => (
            <li key={n}>
              <button type="button" onClick={() => open(m)}>
                <span className="ask-ref" aria-hidden="true">
                  {n}
                </span>
                <span className="ask-source">
                  <b className="truncate">
                    <bdi>{displayName(m.chat_title || m.sender.name)}</bdi>
                  </b>
                  <span className="truncate">
                    {m.sender.is_me ? 'You' : displayName(m.sender.name)}: {m.text || saidIn(m)}
                  </span>
                </span>
                <span className="ask-when">{formatRelative(m.timestamp, now)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="fine">
        {answer.sent === 1
          ? 'Made by AI from 1 message. Check the message itself before you rely on it.'
          : `Made by AI from ${answer.sent} messages. Check the messages themselves before you rely on it.`}
      </p>
    </>
  )
}
