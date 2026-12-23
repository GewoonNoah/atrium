import { Copy } from 'lucide-react'
import type { KeyboardEvent, ReactNode } from 'react'
import { bridgeError } from '@/lib/ai'
import { factsIn, type Fact } from '@/lib/facts'
import type { Words } from '@/lib/richtext'
import { useStore } from '@/store'
import { canOpenEvent, openEvent } from '@/lib/calendar'

function copy(text: string): void {
  const { showToast } = useStore.getState()
  navigator.clipboard.writeText(text).then(
    () => showToast('Copied'),
    () => showToast('Could not copy', { tone: 'error' }),
  )
}

function FactLink(props: { fact: Fact; text: string; message: string; from: string }) {
  const { fact, text, message, from } = props
  if (fact.type === 'email') {
    return (
      <a className="fact" href={`mailto:${fact.value}`} target="_blank" rel="noreferrer">
        {text}
      </a>
    )
  }
  if (fact.type === 'when' && !canOpenEvent()) return text
  const act = (): void => {
    if (fact.type !== 'when') return copy(fact.value)
    const line = message.split('\n').find((l) => l.includes(text)) ?? message
    openEvent({ title: line.trim(), notes: `${from}: ${message}`, start: fact.at }).catch(
      (e: unknown) =>
        useStore
          .getState()
          .showToast(bridgeError(e, 'Could not open your calendar'), { tone: 'error' }),
    )
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    act()
  }
  // Not a <button>: that would not break over two lines with the text around it.
  return (
    <span
      role="button"
      tabIndex={0}
      className="fact"
      title={fact.type === 'when' ? 'Put in your calendar' : 'Click to copy'}
      onClick={act}
      onKeyDown={onKeyDown}
    >
      {text}
    </span>
  )
}

/** Draws text with the phone numbers, addresses, IBANs and moments in it ready to use. */
export function factsOf(message: string, at: number, from: string): Words {
  const now = Date.now()
  return (text) => {
    const facts = factsIn(text, at, now)
    if (facts.length === 0) return text
    const out: ReactNode[] = []
    let last = 0
    for (const fact of facts) {
      out.push(text.slice(last, fact.start))
      const part = text.slice(fact.start, fact.end)
      out.push(<FactLink key={fact.start} fact={fact} text={part} message={message} from={from} />)
      last = fact.end
    }
    out.push(text.slice(last))
    return out
  }
}

export function CodeButton({ code }: { code: string }) {
  return (
    <button type="button" className="code-btn" onClick={() => copy(code)}>
      <Copy size={14} aria-hidden="true" /> Copy code <b>{code}</b>
    </button>
  )
}
