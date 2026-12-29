import { CalendarClock, ChevronDown, FileText, Plus, Send, Settings2, Sparkles } from 'lucide-react'
import { useState, type RefObject } from 'react'
import { Tick } from '@/components/Tick'
import { getClient } from '@/api/session'
import type { MailTemplate } from '@/api/mail'
import { Popover } from '@/components/Popover'
import { draftWords, type MailDraft } from '@/lib/mailDrafts'
import { draftMail, mailAsText, rewriteMail, type Rewrite } from '@/lib/mailAi'
import { snoozePresets } from '@/lib/time'
import { useStore } from '@/store'
import { useAiReady } from '../chatActions'
import { errorMessage } from '../dialogs/kit'
import type { RichHandle } from './RichText'

/** The arrow beside Send: other moments to send. */
export function LaterMenu({
  disabled,
  planned,
  onAt,
  onNow,
}: {
  disabled: boolean
  /** It is in the outbox already, so sending now is a choice of its own. */
  planned: boolean
  onAt: (at: number) => void
  onNow: () => void
}) {
  const { openDialog } = useStore.getState()
  return (
    <Popover
      label="Send later"
      side="top"
      align="start"
      trigger={(p) => (
        <button
          type="button"
          className="btn primary split-more"
          aria-label="Send later"
          title="Send later"
          disabled={disabled}
          {...p}
        >
          <ChevronDown size={15} aria-hidden="true" />
        </button>
      )}
    >
      {(close) => (
        <>
          {planned && (
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                close()
                onNow()
              }}
            >
              <Send size={15} aria-hidden="true" /> Send now
              <Tick />
            </button>
          )}
          {snoozePresets(Date.now()).map((t) => (
            <button
              key={t.id}
              type="button"
              className="menu-item"
              onClick={() => {
                close()
                onAt(t.at)
              }}
            >
              <CalendarClock size={15} aria-hidden="true" /> {t.label}
              <span className="hint">{t.hint}</span>
              <Tick />
            </button>
          ))}
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              close()
              openDialog({
                type: 'mail-when',
                title: 'When does it go out?',
                sub: 'Atrium has to be open at that time. Otherwise it goes out at the next start.',
                action: 'Send later',
                run: onAt,
              })
            }}
          >
            <CalendarClock size={15} aria-hidden="true" /> Choose a time…
          </button>
        </>
      )}
    </Popover>
  )
}

export function TemplateMenu({
  templates,
  draft,
  onPick,
}: {
  templates: MailTemplate[]
  draft: MailDraft
  onPick: (t: MailTemplate) => void
}) {
  const { openDialog, openMailPage } = useStore.getState()
  const words = draftWords(draft)
  return (
    <Popover
      label="Templates"
      side="top"
      align="start"
      className="mail-move scroll"
      trigger={(p) => (
        <button
          type="button"
          className="icon-btn"
          aria-label="Templates"
          title="Templates (/ at the start of a line)"
          {...p}
        >
          <FileText size={17} />
        </button>
      )}
    >
      {(close) => (
        <>
          {templates.map((t) => (
            <button
              key={t.id}
              type="button"
              className="menu-item"
              onClick={() => {
                close()
                onPick(t)
              }}
            >
              <FileText size={15} aria-hidden="true" /> <span className="truncate">{t.name}</span>
            </button>
          ))}
          {templates.length > 0 && <div className="menu-sep" role="separator" />}
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              close()
              openDialog({ type: 'mail-template', start: { subject: draft.subject, text: words } })
            }}
          >
            <Plus size={15} aria-hidden="true" />{' '}
            {words ? 'Save this as a template…' : 'New template…'}
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              close()
              openMailPage('texts')
            }}
          >
            <Settings2 size={15} aria-hidden="true" /> Signatures and templates
          </button>
        </>
      )}
    </Popover>
  )
}

/**
 * Writes or rewrites the text above the signature with the person's own AI service. The result is
 * only text in the field, with a way back.
 */
export function WriteHelp({
  draft: d,
  editor,
}: {
  draft: MailDraft
  editor: RefObject<RichHandle | null>
}) {
  const ready = useAiReady()
  const language = useStore((s) => s.prefs.language)
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  const [notes, setNotes] = useState('')
  if (!ready) return null
  const words = draftWords(d)

  const run = async (make: () => Promise<string>): Promise<void> => {
    const { showToast } = useStore.getState()
    editor.current?.flush()
    const draft = (): MailDraft | undefined =>
      useStore.getState().mail.drafts.find((x) => x.id === d.id)
    const before = draft()
    setBusy(true)
    try {
      const text = (await make()).trim()
      editor.current?.flush()
      const now = draft()
      if (!text || !now || !editor.current) return
      // Somebody who went on typing meant what they typed.
      if (now.text !== before?.text)
        return showToast('You changed the text in the meantime, so it stays as it is')
      editor.current.setWords(text)
      setAsking(false)
      setNotes('')
      showToast('Read it before you send it', {
        undo: () => editor.current?.setAll(before.html ?? ''),
      })
    } catch (error) {
      showToast(errorMessage(error), { tone: 'error' })
    } finally {
      setBusy(false)
    }
  }
  const write = (): void => {
    const s = useStore.getState()
    const me = s.mail.boxes.find((b) => b.id === d.mailboxId)?.name ?? ''
    void run(async () => {
      const old = d.replyTo
        ? await getClient()
            .mail.peek(d.replyTo)
            .catch(() => null)
        : null
      const all = words ? `${notes}\n${words}` : notes
      return draftMail(all, old && mailAsText(old), me)
    })
  }
  const change = (how: Rewrite) => void run(() => rewriteMail(words, how))

  return (
    <>
      <Popover
        label="Help with writing"
        side="top"
        align="start"
        trigger={(p) => (
          <button
            type="button"
            className="icon-btn"
            aria-label="Help with writing"
            title="Help with writing, from your own AI service"
            disabled={busy}
            {...p}
          >
            {busy ? <span className="spinner" /> : <Sparkles size={17} />}
          </button>
        )}
      >
        {(close) => {
          const item = (label: string, act: () => void, off = false) => (
            <button
              type="button"
              className="menu-item"
              disabled={off}
              onClick={() => {
                close()
                act()
              }}
            >
              <Sparkles size={15} aria-hidden="true" /> {label}
            </button>
          )
          return (
            <>
              {item(d.replyTo ? 'Draft an answer…' : 'Draft from a few words…', () =>
                setAsking(true),
              )}
              {item('Make it shorter', () => change('shorter'), !words)}
              {item('Make it friendlier', () => change('friendlier'), !words)}
              {item(`Translate to ${language}`, () => change('translate'), !words)}
              <span className="menu-note">
                {d.replyTo
                  ? 'Your text, and for an answer the mail you answer, go to your AI service.'
                  : 'Your text goes to your AI service.'}
              </span>
            </>
          )
        }}
      </Popover>
      {asking && (
        <form
          className="mail-help"
          onSubmit={(e) => {
            e.preventDefault()
            if (notes.trim() && !busy) write()
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            e.stopPropagation()
            setAsking(false)
          }}
        >
          <Sparkles size={15} aria-hidden="true" />
          <input
            autoFocus
            value={notes}
            aria-label="What do you want to say?"
            placeholder="What do you want to say? A few words are enough"
            maxLength={1000}
            onChange={(e) => setNotes(e.target.value)}
          />
          <button className="btn primary" disabled={busy || !notes.trim()}>
            {busy ? 'Writing…' : 'Write'}
          </button>
          <button type="button" className="btn" onClick={() => setAsking(false)}>
            Cancel
          </button>
        </form>
      )}
    </>
  )
}
