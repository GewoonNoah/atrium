import { Copy } from 'lucide-react'
import { useState, type KeyboardEvent, type ReactNode } from 'react'
import type { EventSource } from '@/lib/eventSource'
import { factsIn, type Fact } from '@/lib/facts'
import type { Words } from '@/lib/richtext'
import { useStore } from '@/store'
import { MomentCard, type MomentOf } from '../calendar/MomentCard'
import { PersonCard } from '../mail/PersonCard'

function copy(text: string): void {
  const { showToast } = useStore.getState()
  navigator.clipboard.writeText(text).then(
    () => showToast('Copied', { tone: 'done' }),
    () => showToast('Could not copy', { tone: 'error' }),
  )
}

const TITLE = 120
/** The line with the date says best what it is about. */
function titleFrom(message: string, part: string): string {
  const line = (message.split('\n').find((l) => l.includes(part)) ?? message).trim()
  return line.length > TITLE ? `${line.slice(0, TITLE - 1).trimEnd()}…` : line
}

function FactLink({ fact, text, about }: { fact: Fact; text: string; about: () => MomentOf }) {
  const [open, setOpen] = useState<HTMLElement | null>(null)
  const mail = useStore((s) => s.mail.boxes.length > 0)
  // Without a mailbox here the mail program of the computer is the one to write with.
  if (fact.type === 'email' && !mail) {
    return (
      <a className="fact" href={`mailto:${fact.value}`} target="_blank" rel="noreferrer">
        {text}
      </a>
    )
  }
  const card = fact.type === 'when' || fact.type === 'email'
  const act = (el: HTMLElement): void => {
    if (!card) return copy(fact.value)
    setOpen(open ? null : el)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    act(event.currentTarget)
  }
  // Not a <button>: that would not break over two lines with the text around it.
  return (
    <>
      <span
        role="button"
        tabIndex={0}
        className="fact"
        title={
          fact.type === 'when'
            ? 'Put in your calendar, and more'
            : fact.type === 'email'
              ? `About ${fact.value}`
              : 'Click to copy'
        }
        aria-haspopup={card || undefined}
        aria-expanded={card ? !!open : undefined}
        onClick={(event) => act(event.currentTarget)}
        onKeyDown={onKeyDown}
      >
        {text}
      </span>
      {open && fact.type === 'when' && (
        <MomentCard
          when={fact}
          about={about()}
          anchor={{ el: open }}
          onClose={() => setOpen(null)}
        />
      )}
      {open && fact.type === 'email' && (
        <PersonCard who={{ email: fact.value }} anchor={open} onClose={() => setOpen(null)} />
      )}
    </>
  )
}

/** Draws text with the phone numbers, addresses, IBANs and dates in it ready to use. */
export function factsOf(message: string, at: number, from: string, source: EventSource): Words {
  const now = Date.now()
  return (text) => {
    const facts = factsIn(text, at, now)
    if (facts.length === 0) return text
    const out: ReactNode[] = []
    let last = 0
    for (const fact of facts) {
      out.push(text.slice(last, fact.start))
      const part = text.slice(fact.start, fact.end)
      const about = (): MomentOf => ({
        title: titleFrom(message, part),
        notes: `${from}: ${message}`,
        source,
      })
      out.push(<FactLink key={fact.start} fact={fact} text={part} about={about} />)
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
