import { Tick } from '@/components/Tick'
import { File as FileIcon, Paperclip, Send, Sparkles, Trash2, X } from 'lucide-react'
import {
  Suspense,
  lazy,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react'
import { useFileDrop } from '@/hooks/useFileDrop'
import { hasMod, isComposing } from '@/lib/keys'
import { addPeople, formatAddress, mailPeople, parseAddresses, writesHere } from '@/lib/mail'
import { firstGap } from '@/lib/mailAnswers'
import { draftText, draftWords, isUntouched, type MailDraft } from '@/lib/mailDrafts'
import { QUOTE_ID, SIGN_ID, draftHtml, elementText, readHtml } from '@/lib/mailRich'
import { readInline } from '@/lib/signaturePicture'
import { td } from '@/lib/i18n'
import { formatFileSize } from '@/lib/time'
import { getClient } from '@/api/session'
import type { MailAddress, MailMessage, MailTemplate } from '@/api/mail'
import { useStore } from '@/store'
import { ErrorLine, errorMessage } from '../dialogs/kit'
import { AddressField } from './AddressField'
import { SuggestList } from '../thread-parts/SuggestList'
import { OldMail } from './OldMail'
import { LaterMenu, TemplateMenu, WriteHelp } from './ComposerTools'
import {
  MAX_FILES_SIZE,
  keepPrepared,
  oldMail,
  planMail,
  savePlanned,
  saveToServer,
  sendMail,
} from './compose'
import { goesOut } from './later'
import { RemindMenu, afterDays } from './RemindMenu'
import type { RichChange, RichHandle } from './RichText'
import { insertTemplate, slashAt, useTemplates } from './templates'

/** The editor is large, and only needed by who writes. */
const RichText = lazy(() => import('./RichText'))

/** What is still missing in an answer that the AI service wrote. */
const gapIn = (d: MailDraft): string | null => {
  const words = draftWords(d)
  const gap = firstGap(words)
  return gap && words.slice(gap.start, gap.end)
}

/** The page of a web mailbox stays for three minutes. */
const WARM_AGAIN_MS = 2 * 60_000

type Kind = 'to' | 'cc' | 'bcc'
const KINDS: Kind[] = ['to', 'cc', 'bcc']
const MOVE_TO: Record<Kind, string> = { to: 'Move to To', cc: 'Move to Cc', bcc: 'Move to Bcc' }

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
  const boxes = useMemo(() => all.filter(writesHere), [all])
  const known = useKnownPeople()
  const { patchDraft, dropDraft, closeComposer, openDialog } = useStore.getState()
  const [typed, setTyped] = useState<Record<Kind, string>>({ to: '', cc: '', bcc: '' })
  const [copies, setCopies] = useState(d.cc.length + d.bcc.length > 0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const root = useRef<HTMLElement>(null)
  const editor = useRef<RichHandle | null>(null)
  const pictures = useRef<HTMLInputElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const templates = useTemplates()
  const [slash, setSlash] = useState<{ from: number; query: string } | null>(null)
  const [pick, setPick] = useState(0)
  const { planned } = d
  // Atrium writes this one in the page of the mailbox. For an answer that page decides who gets it
  // and what it is about, and it takes the files of a mail that is forwarded.
  const web = boxes.find((b) => b.id === d.mailboxId)?.kind === 'web'
  const fixed = web && !!d.replyTo
  const kept = web && !!d.forward
  // That page opens now, out of sight, so that Send does not have to wait for it. It goes away after
  // a while, so somebody who is still writing asks for it again.
  const warmed = useRef({ box: '', at: 0 })
  useEffect(() => {
    const { box, at } = warmed.current
    if (!web || (box === d.mailboxId && Date.now() - at < WARM_AGAIN_MS)) return
    warmed.current = { box: d.mailboxId, at: Date.now() }
    getClient()
      .mail.warm(d.mailboxId)
      .catch(() => undefined)
  }, [web, d.mailboxId, d.text, d.subject, d.to])
  const old = d.replyTo ?? d.forward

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

  const textOnly = useStore((s) => s.mail.textOnly)
  const signHtml = useStore((s) => s.mail.signs[d.mailboxId] ?? '')
  const [asked, setAsked] = useState(d.html !== undefined)
  // Its old mail is still plain text.
  const [plain] = useState(d.html === undefined && !d.rich)
  // The formatting of the signature; without one that is known at once too.
  useEffect(() => {
    if (asked) return
    let live = true
    void useStore
      .getState()
      .mailSignature(d.mailboxId)
      .then(() => live && setAsked(true))
    return () => {
      live = false
    }
  }, [asked, d.mailboxId])
  // The formatting of a draft from before comes a moment after its text.
  const ready = d.html !== undefined || (asked && !d.rich)
  const page = d.html ?? draftHtml(d.text, d.signature ?? '', signHtml)

  const current = (): MailDraft => useStore.getState().mail.drafts.find((x) => x.id === d.id) ?? d

  // The signature as Atrium put it there, to see whether somebody changes it.
  const signWas = useRef<string | null>(null)
  const took = ({ html, text, words, sign, own }: RichChange): void => {
    const now = current()
    if (own || signWas.current === null) signWas.current = sign
    const next = { ...now, html, text, words }
    if (own) {
      patchDraft(d.id, {
        ...{ html, text, words },
        ...(isUntouched(now) && { start: draftText(next) }),
      })
      return
    }
    // Only the formatting is different: nothing else says that this draft was changed.
    const looks = now.html !== undefined && !!words && draftText(next) === now.start
    const signEdited = sign !== signWas.current && { signEdited: true }
    change({ html, text, words, ...signEdited, ...(looks && { start: '' }) })
  }

  // Leaving a prepared mail keeps the changes, a moment later: the editor still gives its last letters.
  useEffect(() => () => void setTimeout(() => void keepPrepared(d.id)), [d.id])

  // A mail from a web mailbox that has no signature yet, such as one from before Atrium knew it.
  const [begins, setBegins] = useState(false)
  const unsigned = web && d.signature === '' && !d.replaces
  const { id, mailboxId: from } = d
  const stored = useStore((s) => s.mail.signatures[from])
  useEffect(() => {
    if (unsigned) void useStore.getState().mailSignature(from)
  }, [unsigned, from])
  useEffect(() => {
    if (!begins || !unsigned || !stored) return
    // What was typed a moment ago is of the person.
    editor.current?.flush()
    editor.current?.setPart(SIGN_ID, signHtml)
    useStore.getState().patchDraft(id, { signature: stored })
  }, [begins, unsigned, id, stored, signHtml])
  const [looking, setLooking] = useState(false)
  const findSignature = async (): Promise<void> => {
    setError(null)
    setLooking(true)
    try {
      const now = await getClient().mail.signatureFromSent(from)
      useStore.getState().tookSignature(from, now)
    } catch (e) {
      setError(errorMessage(e, 'Atrium could not get your signature'))
    }
    setLooking(false)
  }

  const begun = (h: RichHandle): void => {
    setBegins(true)
    if (!toFirst) {
      // Of an answer that was written ahead, first what is still missing.
      const gap = d.ai && gapIn(d)
      if (!gap || !h.select(gap)) h.focusStart()
    }
    const was = plain ? h.partText(QUOTE_ID) : null
    if (was === null) return
    void oldMail(d).then((old) => {
      if (old !== null) editor.current?.setPart(QUOTE_ID, old, was)
    })
  }

  const changeSender = (mailboxId: string): void => {
    change({ mailboxId })
    if (d.signature === undefined) return
    void useStore
      .getState()
      .mailSignature(mailboxId)
      .then(() => {
        const s = useStore.getState().mail
        const now = s.drafts.find((x) => x.id === d.id)
        if (!now || now.mailboxId !== mailboxId) return
        // One that was changed by hand is theirs.
        const html = s.signs[mailboxId] ?? ''
        const was = signHtml ? elementText(readHtml(signHtml).body) : undefined
        editor.current?.setPart(SIGN_ID, html, was)
        patchDraft(d.id, { signature: s.signatures[mailboxId] ?? '' })
      })
  }

  const matches = slash
    ? templates.filter((t) => t.name.toLowerCase().includes(slash.query.toLowerCase())).slice(0, 8)
    : []
  const chosen = Math.min(pick, matches.length - 1)
  const look = (): void => {
    const line = editor.current?.beforeCaret() ?? ''
    const next = slashAt(line, line.length)
    if (next?.query !== slash?.query) {
      setSlash(next)
      setPick(0)
    }
  }
  const fill = (t: MailTemplate | undefined): void => {
    const el = editor.current
    if (!t || !el) return
    const back = slash ? slash.query.length + 1 : 0
    setSlash(null)
    void insertTemplate(t, (text) => el.insertText(text, back), el.select, d).then((subject) => {
      if (subject && !current().subject.trim()) patchDraft(d.id, { subject })
    })
  }
  const onKeys = (e: KeyboardEvent): void => {
    if (e.key === 'Enter' && hasMod(e)) {
      e.preventDefault()
      e.stopPropagation()
      return send()
    }
    if (matches.length === 0 || isComposing(e.nativeEvent)) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const step = e.key === 'ArrowDown' ? 1 : -1
      setPick((chosen + step + matches.length) % matches.length)
    } else if ((e.key === 'Enter' || e.key === 'Tab') && slash) fill(matches[chosen])
    else if (e.key === 'Escape') setSlash(null)
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  const addPictures = async (files: File[]): Promise<void> => {
    try {
      for (const file of files) {
        const p = await readInline(file)
        editor.current?.insertPicture(p)
      }
    } catch (e) {
      setError(errorMessage(e, 'This picture could not be read'))
    }
  }
  const onPaste = (e: ClipboardEvent): void => {
    const files = [...e.clipboardData.files]
    // Word and Excel give a picture of the text as well.
    if (files.length === 0 || e.clipboardData.types.includes('text/html')) return
    e.preventDefault()
    e.stopPropagation()
    const isPicture = (f: File): boolean => f.type.startsWith('image/')
    void addPictures(files.filter(isPicture))
    addFiles(files.filter((f) => !isPicture(f)))
  }

  /** Takes what was typed but is no chip yet along; null when it is no address. */
  const settle = (): MailDraft | null => {
    editor.current?.flush()
    const next = { ...current() }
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
    const gap = next.ai && gapIn(next)
    if (gap) {
      editor.current?.select(gap)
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
      await (planned ? savePlanned(d.id) : saveToServer(d.id))
    } catch (e) {
      setBusy(false)
      setError(errorMessage(e, 'Could not save the draft. It is still here.'))
    }
  }

  const discard = (): void => {
    // What was typed a moment ago is not in the draft yet.
    editor.current?.flush()
    const kept = current()
    if (isUntouched(kept)) return dropDraft(d.id)
    if (planned)
      return openDialog({
        type: 'confirm',
        title: 'Forget these changes?',
        text: 'The mail stays in the outbox as it was.',
        action: 'Forget changes',
        run: () => dropDraft(d.id),
      })
    dropDraft(d.id)
    const { showToast, restoreDraft } = useStore.getState()
    showToast('Thrown away', { undo: () => restoreDraft(kept) })
  }

  const problem = error ?? d.problem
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
        if (files.length === 0 || e.defaultPrevented) return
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
            : planned.review
              ? 'Your AI agent prepared this mail. It goes out when you press Send, or when you tell your agent to send it.'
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
          {!copies && !fixed && (
            <button className="link-btn" onClick={() => setCopies(true)}>
              Cc and Bcc
            </button>
          )}
        </div>
        {fixed && (
          <div className="mail-field">
            <label htmlFor="mail-goes-to">To</label>
            <output id="mail-goes-to">{[...d.to, ...d.cc].map(formatAddress).join(', ')}</output>
          </div>
        )}
        {(fixed ? [] : copies ? KINDS : (['to'] as Kind[])).map((kind) => (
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
            moves={KINDS.filter((k) => k !== kind).map((k) => ({
              label: MOVE_TO[k],
              run: (p) => {
                setCopies(true)
                change({
                  [kind]: d[kind].filter((x) => x.email !== p.email),
                  [k]: addPeople(d[k], [p]),
                })
              },
            }))}
          />
        ))}
        <div className="mail-field">
          <label htmlFor="mail-subject">Subject</label>
          <input
            id="mail-subject"
            type="text"
            value={d.subject}
            readOnly={fixed || kept}
            maxLength={500}
            dir="auto"
            onChange={(e) => change({ subject: e.target.value })}
            onKeyDown={(e) => {
              // On to the text and not to the bar above it, which Shift+Tab goes to from there.
              if (e.key !== 'Tab' || e.shiftKey || hasMod(e) || !editor.current) return
              e.preventDefault()
              editor.current.focusStart()
            }}
          />
        </div>
      </div>
      {web && !d.signature && !d.replaces && (
        <div className="mail-notice">
          <span>
            Your computer sends this from the page of the mailbox, with the signature you have
            there.
          </span>
          <button className="btn" disabled={looking} onClick={() => void findSignature()}>
            {looking ? 'One moment…' : 'Show my signature here'}
          </button>
        </div>
      )}
      {textOnly && !web && (
        <p className="mail-notice">
          Atrium on your computer is an older version, which sends this mail without formatting.
          Update it there.
        </p>
      )}
      {/* Before the keys and files get to the editor, which has plans of its own with them. */}
      <div className="mail-rich-wrap" onKeyDownCapture={onKeys} onPasteCapture={onPaste}>
        {ready ? (
          <Suspense fallback={<div className="mail-body" />}>
            <RichText
              html={page}
              handle={editor}
              onReady={begun}
              label="Text of the mail"
              onChange={took}
              onCaret={look}
              onPicture={() => pictures.current?.click()}
            />
          </Suspense>
        ) : (
          <div className="mail-body" />
        )}
      </div>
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
            onPick={(i) => fill(matches[i])}
            onHover={setPick}
          />
        </div>
      )}
      {web && old && <OldMail key={old} id={old} />}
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
              {i === 0 && !kept && (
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
            <Tick />
          </button>
          {!web && (
            <LaterMenu
              disabled={busy || boxes.length === 0}
              planned={!!planned?.waiting}
              onAt={later}
              onNow={() => checked(() => void finish(savePlanned(d.id, 'now')))}
            />
          )}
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
        <input
          ref={pictures}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            void addPictures([...(e.target.files ?? [])])
            e.target.value = ''
          }}
        />
        <TemplateMenu templates={templates} draft={d} onPick={fill} />
        {!web && (
          <RemindMenu
            label="Remind me when nobody answers"
            side="top"
            days={d.remindDays}
            onPick={(days) => change({ remindDays: days || undefined })}
          >
            {d.remindDays ? afterDays(d.remindDays) : null}
          </RemindMenu>
        )}
        <WriteHelp draft={d} editor={editor} />
        <span className="mail-tools-gap" />
        {!planned && (
          <button className="btn" disabled={busy} onClick={() => void save()}>
            Save draft
            <Tick />
          </button>
        )}
        {planned?.review && (
          <button
            className="btn"
            disabled={busy}
            title="Your agent goes on with your version"
            onClick={() => void save()}
          >
            Save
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
          <Tick />
        </button>
      </footer>
      {dragging && <div className="mail-drop">Drop files to add them</div>}
    </section>
  )
}
