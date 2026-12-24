import { File as FileIcon, Paperclip, Send, Sparkles, Trash2, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useFileDrop } from '@/hooks/useFileDrop'
import { hasMod } from '@/lib/keys'
import { addPeople, mailPeople, parseAddresses } from '@/lib/mail'
import { firstGap } from '@/lib/mailAnswers'
import { draftText, isUntouched, type MailDraft } from '@/lib/mailDrafts'
import { hasSignature, ownWords, swapSignature } from '@/lib/mailText'
import { td } from '@/lib/i18n'
import { formatFileSize } from '@/lib/time'
import { getClient } from '@/api/session'
import type { MailAddress, MailMessage, MailTemplate } from '@/api/mail'
import { useStore } from '@/store'
import { ErrorLine, errorMessage } from '../dialogs/kit'
import { AddressField } from './AddressField'
import { SuggestList } from '../thread-parts/SuggestList'
import { LaterMenu, TemplateMenu, WriteHelp } from './ComposerTools'
import { MAX_FILES_SIZE, planMail, savePlanned, saveToServer, sendMail } from './compose'
import { goesOut } from './later'
import { RemindMenu, afterDays } from './RemindMenu'
import { SignatureFrame } from './SignatureFrame'
import { insertTemplate, slashAt, useTemplates } from './templates'

type Kind = 'to' | 'cc' | 'bcc'
const KINDS: Kind[] = ['to', 'cc', 'bcc']

/** Mail read only to know who someone writes to. Once per run of Atrium is enough. */
let history: MailMessage[] | null = null

function useKnownPeople(): MailAddress[] {
  const [older, setOlder] = useState(history)
  useEffect(() => {
    if (history) return
    history = []
    const { list } = getClient().mail
    Promise.all([list({ role: 'sent', limit: 200 }), list({ limit: 200 })])
      .then((pages) => {
        history = pages.flatMap((p) => p.messages)
        setOlder(history)
      })
      .catch(() => (history = null))
  }, [])
  return useMemo(() => {
    const { mail, contacts } = useStore.getState()
    const all = new Map([...(older ?? []), ...Object.values(mail.messages)].map((m) => [m.id, m]))
    const own = new Set(mail.boxes.map((b) => b.email.toLowerCase()))
    return mailPeople(all.values(), Object.values(contacts), own)
  }, [older])
}

export function Composer({ id }: { id: string }) {
  const draft = useStore((s) => s.mail.drafts.find((d) => d.id === id))
  if (!draft) return null
  return <Form draft={draft} />
}

function Form({ draft: d }: { draft: MailDraft }) {
  const all = useStore((s) => s.mail.boxes)
  const boxes = useMemo(() => all.filter((b) => b.kind === 'imap'), [all])
  const known = useKnownPeople()
  const { patchDraft, dropDraft, closeComposer, openDialog } = useStore.getState()
  const [typed, setTyped] = useState<Record<Kind, string>>({ to: '', cc: '', bcc: '' })
  const [copies, setCopies] = useState(d.cc.length + d.bcc.length > 0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const root = useRef<HTMLElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const caret = useRef(0)
  const templates = useTemplates()
  const [slash, setSlash] = useState<{ from: number; query: string } | null>(null)
  const [pick, setPick] = useState(0)
  const { planned } = d

  const change = (patch: Partial<MailDraft>): void => {
    setError(null)
    // From the first letter on it is a mail of the person, not one of the AI service.
    const ai = d.ai && !d.ai.edited && 'text' in patch ? { ai: { ...d.ai, edited: true } } : {}
    patchDraft(d.id, { problem: undefined, ...ai, ...patch })
  }
  const addFiles = (files: File[]): void => {
    if (files.length === 0) return
    const next = [...d.files, ...files]
    if (next.reduce((n, f) => n + f.size, 0) > MAX_FILES_SIZE)
      return setError('The files are larger than 25 MB together, which most mail servers refuse.')
    change({ files: next })
  }
  const dragging = useFileDrop(root, '.mail-composer', addFiles)

  // An answer starts above the quoted mail, a new one with who it is for.
  const toFirst = d.to.length === 0
  useEffect(() => {
    if (toFirst || !area.current) return
    area.current.focus()
    // Of an answer that was written ahead, first what is still missing.
    const gap = d.ai && firstGap(ownWords(d.text, d.signature).words)
    area.current.setSelectionRange(gap?.start ?? 0, gap?.end ?? 0)
    area.current.scrollTop = 0
    // Only when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A signature that comes in, or another one, must not move the caret to the end.
  useLayoutEffect(() => {
    if (area.current && document.activeElement === area.current)
      area.current.setSelectionRange(caret.current, caret.current)
  }, [d.signature])

  const signed = useStore((s) => !!s.mail.formatted[d.mailboxId])
  const signature = useStore((s) => s.mail.signatures[d.mailboxId] ?? '')
  const [showSign, setShowSign] = useState(false)

  const changeSender = (mailboxId: string): void => {
    change({ mailboxId })
    if (d.signature === undefined) return
    void useStore
      .getState()
      .mailSignature(mailboxId)
      .then((next) => {
        const now = useStore.getState().mail.drafts.find((x) => x.id === d.id)
        if (!now || now.mailboxId !== mailboxId) return
        const text = swapSignature(now.text, now.signature ?? '', next)
        // One that was changed by hand is theirs.
        if (text === null) return
        const start = isUntouched(now) ? draftText({ ...now, text }) : now.start
        patchDraft(d.id, { text, signature: next, start })
      })
  }

  const matches = slash
    ? templates.filter((t) => t.name.toLowerCase().includes(slash.query.toLowerCase())).slice(0, 8)
    : []
  const chosen = Math.min(pick, matches.length - 1)
  const look = (el: HTMLTextAreaElement): void => {
    caret.current = el.selectionStart
    const next = el.selectionStart === el.selectionEnd ? slashAt(el.value, el.selectionStart) : null
    if (next?.from !== slash?.from || next?.query !== slash?.query) {
      setSlash(next)
      setPick(0)
    }
  }
  const fill = (t: MailTemplate | undefined, from = caret.current, to = from): void => {
    const el = area.current
    if (!t || !el) return
    setSlash(null)
    void insertTemplate(t, { el, from, to }, d).then((subject) => {
      const now = useStore.getState().mail.drafts.find((x) => x.id === d.id)
      if (subject && now && !now.subject.trim()) patchDraft(d.id, { subject })
    })
  }

  /** Takes what was typed but is no chip yet along; null when it is no address. */
  const settle = (): MailDraft | null => {
    const next = { ...d }
    for (const kind of KINDS) {
      const { people, rest } = parseAddresses(typed[kind])
      if (rest) {
        setError(`“${rest}” is not an email address`)
        return null
      }
      next[kind] = addPeople(d[kind], people)
    }
    setTyped({ to: '', cc: '', bcc: '' })
    patchDraft(d.id, {
      to: next.to,
      cc: next.cc,
      bcc: next.bcc,
      mailboxId: boxes.some((b) => b.id === d.mailboxId) ? d.mailboxId : (boxes[0]?.id ?? ''),
    })
    return next
  }

  /** Runs `go` when the mail is complete enough to send. */
  const checked = (go: () => void): void => {
    if (busy) return
    const next = settle()
    if (!next) return
    if (next.to.length + next.cc.length + next.bcc.length === 0)
      return setError('Fill in who gets this mail')
    const gap = next.ai && firstGap(ownWords(next.text, next.signature).words)
    if (gap) {
      area.current?.focus()
      area.current?.setSelectionRange(gap.start, gap.end)
      return setError('Something is still missing: fill in what is between [ and ].')
    }
    if (next.subject.trim()) return go()
    openDialog({
      type: 'confirm',
      title: 'Send without a subject?',
      text: 'People find a mail with a subject more easily.',
      action: 'Send anyway',
      run: go,
    })
  }
  const finish = async (work: Promise<void>): Promise<void> => {
    setBusy(true)
    try {
      await work
    } catch (e) {
      setBusy(false)
      setError(errorMessage(e, 'That did not work. Your text is still here.'))
    }
  }
  const later = (at: number): void =>
    checked(() => void finish(planned ? savePlanned(d.id, at) : planMail(d.id, at)))
  // A mail in the outbox keeps its time, unless that passed or somebody has to decide.
  const send = (): void =>
    checked(() => {
      if (!planned) sendMail(d.id)
      else void finish(savePlanned(d.id, planned.waiting ? undefined : 'now'))
    })

  const save = async (): Promise<void> => {
    if (busy || !settle()) return
    setBusy(true)
    try {
      await saveToServer(d.id)
    } catch (e) {
      setBusy(false)
      setError(errorMessage(e, 'Could not save the draft. It is still here.'))
    }
  }

  const discard = (): void => {
    if (isUntouched(d)) return dropDraft(d.id)
    if (planned)
      return openDialog({
        type: 'confirm',
        title: 'Forget these changes?',
        text: 'The mail stays in the outbox as it was.',
        action: 'Forget changes',
        run: () => dropDraft(d.id),
      })
    openDialog({
      type: 'confirm',
      title: 'Throw this mail away?',
      text: 'What you wrote here is gone after this.',
      action: 'Throw away',
      danger: true,
      run: () => dropDraft(d.id),
    })
  }

  const problem = error ?? d.problem
  const formatted = signed && hasSignature(d.text, signature)
  return (
    <section
      ref={root}
      className={`mail-reader mail-composer${dragging ? ' dropping' : ''}`}
      aria-label="New mail"
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || !hasMod(e)) return
        e.preventDefault()
        send()
      }}
      onPaste={(e) => {
        const files = [...e.clipboardData.files]
        if (files.length === 0) return
        e.preventDefault()
        addFiles(files)
      }}
    >
      <header className="mail-compose-head">
        <h2 className="truncate">{d.subject || (d.replyTo ? 'Reply' : 'New mail')}</h2>
        <button
          className="icon-btn"
          aria-label="Close and keep the draft"
          title="Close and keep the draft (Esc)"
          onClick={closeComposer}
        >
          <X size={17} />
        </button>
      </header>
      {planned && (
        <p className="mail-notice">
          {planned.waiting
            ? `${goesOut(planned.at, d.at)}. Until you save, it goes as it was.`
            : 'This mail is in the outbox and waits for you.'}
        </p>
      )}
      {d.ai && !d.ai.edited && (
        <p className="mail-notice ready-note">
          <Sparkles size={16} aria-hidden="true" />
          <span>Your AI service wrote this. Read it before you send it.</span>
        </p>
      )}
      <div className="mail-fields">
        <div className="mail-field">
          <label htmlFor="mail-from">From</label>
          <select
            id="mail-from"
            value={d.mailboxId}
            // An answer belongs to the mailbox that got the mail.
            disabled={boxes.length < 2 || !!d.replyTo || !!d.replaces}
            onChange={(e) => changeSender(e.target.value)}
          >
            {boxes.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name === b.email ? b.email : `${b.name} (${b.email})`}
              </option>
            ))}
          </select>
          {!copies && (
            <button className="link-btn" onClick={() => setCopies(true)}>
              Cc and Bcc
            </button>
          )}
        </div>
        {(copies ? KINDS : (['to'] as Kind[])).map((kind) => (
          <AddressField
            key={kind}
            label={kind === 'to' ? 'To' : kind === 'cc' ? 'Cc' : 'Bcc'}
            people={d[kind]}
            text={typed[kind]}
            known={known}
            autoFocus={kind === 'to' && toFirst}
            onChange={(people) => change({ [kind]: people })}
            onText={(text) => {
              setError(null)
              setTyped((t) => ({ ...t, [kind]: text }))
            }}
          />
        ))}
        <div className="mail-field">
          <label htmlFor="mail-subject">Subject</label>
          <input
            id="mail-subject"
            type="text"
            value={d.subject}
            maxLength={500}
            dir="auto"
            onChange={(e) => change({ subject: e.target.value })}
          />
        </div>
      </div>
      <textarea
        ref={area}
        className="mail-body scroll"
        aria-label="Text of the mail"
        value={d.text}
        dir="auto"
        aria-autocomplete="list"
        onChange={(e) => {
          change({ text: e.target.value })
          look(e.target)
        }}
        onSelect={(e) => look(e.currentTarget)}
        onBlur={() => setSlash(null)}
        onKeyDown={(e) => {
          if (matches.length === 0 || e.nativeEvent.isComposing) return
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            const step = e.key === 'ArrowDown' ? 1 : -1
            setPick((chosen + step + matches.length) % matches.length)
          } else if ((e.key === 'Enter' || e.key === 'Tab') && !hasMod(e) && slash)
            fill(matches[chosen], slash.from, caret.current)
          else if (e.key === 'Escape') {
            e.stopPropagation()
            setSlash(null)
          } else return
          e.preventDefault()
        }}
      />
      {formatted && (
        <div className="mail-sign-note">
          <p>
            <span>Your signature goes out with its formatting and pictures.</span>
            <button
              className="link-btn"
              aria-expanded={showSign}
              onClick={() => setShowSign(!showSign)}
            >
              {showSign ? 'Hide' : 'Show'}
            </button>
          </p>
          {showSign && <SignatureFrame key={d.mailboxId} mailboxId={d.mailboxId} />}
        </div>
      )}
      {slash && matches.length > 0 && (
        <div className="mail-templates">
          <SuggestList
            title="Templates"
            index={chosen}
            items={matches.map((t) => ({
              key: t.id,
              label: `/${t.name}`,
              hint: t.text.replace(/\s+/g, ' '),
            }))}
            onPick={(i) => fill(matches[i], slash.from, caret.current)}
            onHover={setPick}
          />
        </div>
      )}
      {(d.files.length > 0 || !!d.forwardFiles?.length || !!planned?.keep.length) && (
        <ul className="mail-files" aria-label="Files">
          {planned?.keep.map((n) => {
            const f = planned.files[n]
            return (
              f && (
                <li key={`p${n}`}>
                  <span className="mail-file">
                    <FileIcon size={18} aria-hidden="true" />
                    <span>
                      <b className="truncate">{f.name}</b>
                      <small>{formatFileSize(f.size)}</small>
                    </span>
                  </span>
                  <button
                    className="icon-btn small"
                    aria-label={`Remove ${f.name}`}
                    title="Remove"
                    onClick={() =>
                      change({
                        planned: { ...planned, keep: planned.keep.filter((k) => k !== n) },
                        // Nothing else says that this draft was changed.
                        start: '',
                      })
                    }
                  >
                    <X size={14} />
                  </button>
                </li>
              )
            )
          })}
          {d.forwardFiles?.map((name, i) => (
            <li key={`f${i}`}>
              <span className="mail-file">
                <FileIcon size={18} aria-hidden="true" />
                <span>
                  <b className="truncate">{name || 'File'}</b>
                  <small>From the old mail</small>
                </span>
              </span>
              {i === 0 && (
                <button
                  className="icon-btn small"
                  aria-label="Leave out the files of the old mail"
                  title="Leave out the files of the old mail"
                  onClick={() => change({ forward: undefined, forwardFiles: undefined })}
                >
                  <X size={14} />
                </button>
              )}
            </li>
          ))}
          {d.files.map((f, i) => (
            <li key={`${f.name}${i}`}>
              <span className="mail-file">
                <FileIcon size={18} aria-hidden="true" />
                <span>
                  <b className="truncate">{f.name}</b>
                  <small>{formatFileSize(f.size)}</small>
                </span>
              </span>
              <button
                className="icon-btn small"
                aria-label={`Remove ${f.name}`}
                title="Remove"
                onClick={() => change({ files: d.files.filter((_, n) => n !== i) })}
              >
                <X size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {problem && <ErrorLine text={td(problem)} />}
      <footer className="mail-compose-foot">
        <span className="btn-split">
          <button
            className="btn primary"
            disabled={busy || boxes.length === 0}
            title={planned?.waiting ? 'Save (Ctrl+Enter)' : 'Send (Ctrl+Enter)'}
            onClick={send}
          >
            <Send size={15} aria-hidden="true" />{' '}
            {busy ? 'One moment…' : planned?.waiting ? 'Save' : 'Send'}
          </button>
          <LaterMenu
            disabled={busy || boxes.length === 0}
            planned={!!planned?.waiting}
            onAt={later}
            onNow={() => checked(() => void finish(savePlanned(d.id, 'now')))}
          />
        </span>
        <button
          className="icon-btn"
          aria-label="Add files"
          title="Add files"
          onClick={() => picker.current?.click()}
        >
          <Paperclip size={17} />
        </button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            addFiles([...(e.target.files ?? [])])
            e.target.value = ''
          }}
        />
        <TemplateMenu templates={templates} draft={d} onPick={(t) => fill(t, caret.current)} />
        <RemindMenu
          label="Remind me when nobody answers"
          side="top"
          days={d.remindDays}
          onPick={(days) => change({ remindDays: days || undefined })}
        >
          {d.remindDays ? afterDays(d.remindDays) : null}
        </RemindMenu>
        <WriteHelp draft={d} />
        <span className="mail-tools-gap" />
        {!planned && (
          <button className="btn" disabled={busy} onClick={() => void save()}>
            Save draft
          </button>
        )}
        <button
          className="icon-btn"
          aria-label="Throw away"
          title="Throw away"
          disabled={busy}
          onClick={discard}
        >
          <Trash2 size={17} />
        </button>
      </footer>
      {dragging && <div className="mail-drop">Drop files to add them</div>}
    </section>
  )
}
