import { Copy, Languages, ListChecks, X } from 'lucide-react'
import { useState } from 'react'
import type { MailBody, MailPart } from '@/api/mail'
import { webMailOf } from '@/lib/mail'
import { conversationAsText, summarizeMail, translateMail } from '@/lib/mailAi'
import { useStore } from '@/store'
import { useAiReady } from '../chatActions'
import { errorMessage } from '../dialogs/kit'

type Ask = 'summary' | 'talk' | 'translation'

export interface AiHelp {
  ready: boolean
  busy: Ask | null
  note: { title: string; text: string } | null
  ask: (what: Ask) => void
  close: () => void
}

/** The newest so many mails of a conversation go in a summary. */
const MAX_MAILS = 12

/** A summary or translation of the open mail, only after a click and only as text on the screen. */
export function useAiHelp(body: MailBody | undefined, parts: MailPart[]): AiHelp {
  const ready = useAiReady()
  const [busy, setBusy] = useState<Ask | null>(null)
  const [note, setNote] = useState<AiHelp['note']>(null)
  const ask = (what: Ask): void => {
    if (!body || busy) return
    setBusy(what)
    const work = async (): Promise<string> => {
      if (what === 'translation') return translateMail(body.text ?? '')
      if (what === 'summary') return summarizeMail(conversationAsText([body]))
      const { loadMailBody } = useStore.getState()
      // Its page opened the whole conversation of a web mailbox already.
      const all = await Promise.all(
        parts.slice(-MAX_MAILS).map((p) => loadMailBody(p.id, !!webMailOf(p.id))),
      )
      return summarizeMail(conversationAsText(all.filter((b) => b !== null)))
    }
    work()
      .then(
        (text) =>
          setNote({ title: what === 'translation' ? 'Translation' : 'Summary', text: text.trim() }),
        (e: unknown) => useStore.getState().showToast(errorMessage(e), { tone: 'error' }),
      )
      .finally(() => setBusy(null))
  }
  return { ready, busy, note, ask, close: () => setNote(null) }
}

export function AiNote({ help }: { help: AiHelp }) {
  if (help.busy)
    return (
      <p className="mail-quiet" role="status">
        <span className="spinner" aria-hidden="true" />
        <span>{help.busy === 'translation' ? 'Translating…' : 'Reading…'}</span>
      </p>
    )
  if (!help.note) return null
  const { title, text } = help.note
  return (
    <div className="mail-ai" role="region" aria-label={title}>
      <header>
        <b>{title}</b>
        <span>Made by your AI service. Check what matters.</span>
        <button
          className="icon-btn small"
          aria-label="Copy"
          title="Copy"
          onClick={() =>
            void navigator.clipboard
              .writeText(text)
              .then(() => useStore.getState().showToast('Copied', { tone: 'done' }))
          }
        >
          <Copy size={14} />
        </button>
        <button className="icon-btn small" aria-label="Close" title="Close" onClick={help.close}>
          <X size={15} />
        </button>
      </header>
      <div className="mail-ai-text scroll" dir="auto">
        {text}
      </div>
    </div>
  )
}

/** Items for the menu of a mail. */
export function AiItems({ help, talk, close }: { help: AiHelp; talk: boolean; close: () => void }) {
  if (!help.ready) return null
  const item = (Icon: typeof Copy, label: string, what: Ask) => (
    <button
      type="button"
      className="menu-item"
      onClick={() => {
        close()
        help.ask(what)
      }}
    >
      <Icon size={15} aria-hidden="true" /> {label}
    </button>
  )
  return (
    <>
      <div className="menu-sep" role="separator" />
      {item(ListChecks, 'Summarise this mail', 'summary')}
      {talk && item(ListChecks, 'Summarise the conversation', 'talk')}
      {item(Languages, 'Translate', 'translation')}
      <span className="menu-note">The text goes to your AI service.</span>
    </>
  )
}
