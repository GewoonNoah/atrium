import { ApiError } from '@/api/client'
import { getClient } from '@/api/session'
import type { MailBody, OutgoingMail, PlannedMail } from '@/api/mail'
import {
  addPeople,
  forwardSubject,
  forwardText,
  listedMail,
  parseMailto,
  quoteMail,
  replyPeople,
  replySubject,
  webMailOf,
  writesHere,
} from '@/lib/mail'
import { isUntouched, type MailDraft } from '@/lib/mailDrafts'
import { draftHtml, quoteHtml, wrapMail } from '@/lib/mailRich'
import { quoteStart } from '@/lib/mailText'
import { formatClock, formatWake } from '@/lib/time'
import { useStore } from '@/store'
import { errorMessage } from '../dialogs/kit'

/** What most mail servers take, and the core too. */
export const MAX_FILES_SIZE = 25 * 1024 * 1024

const longDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
})

/** "22 December 2026 at 14:05" */
export const mailWhen = (ts: number): string => `${longDate.format(ts)} at ${formatClock(ts)}`

export type AnswerKind = 'reply' | 'replyAll' | 'forward'

export async function answerMail(id: string, kind: AnswerKind): Promise<void> {
  const s = useStore.getState()
  // The page of Gmail does not let Atrium write in it, so there the answer is written in the page.
  const web = webMailOf(id)
  if (web) {
    const box = s.mail.boxes.find((b) => b.id === web.mailbox)
    return writesHere(box) ? answerWeb(listedMail(id), kind) : s.openInPage(id, kind)
  }
  // One answer per mail: go on with the one that was started.
  const started = s.mail.drafts.find(
    (d) => d.state === 'writing' && (kind === 'forward' ? d.forward === id : d.replyTo === id),
  )
  if (started && kind !== 'replyAll') return s.resumeMail(started.id)
  const m = await s.loadMailBody(id)
  if (!m) return s.showToast('This mail could not be opened', { tone: 'error' })
  const box = s.mail.boxes.find((b) => b.id === m.mailbox_id)
  if (kind === 'forward') {
    const files = (m.attachments ?? []).filter((a) => !a.inline)
    s.startMail({
      mailboxId: m.mailbox_id,
      subject: forwardSubject(m.subject),
      text: forwardText(m, mailWhen(m.date)),
      forward: id,
      forwardFiles: files.map((f) => f.name),
    })
    return
  }
  const people = replyPeople(m, box?.email ?? '', kind === 'replyAll')
  if (started) {
    s.patchDraft(started.id, {
      to: addPeople(started.to, people.to),
      cc: addPeople(started.cc, people.cc),
    })
    return s.resumeMail(started.id)
  }
  s.startMail({
    mailboxId: m.mailbox_id,
    ...people,
    subject: replySubject(m.subject),
    text: quoteMail(m, mailWhen(m.date)),
    replyTo: id,
  })
}

/**
 * An answer that goes out through the page of the mailbox. That page puts the old mail under it, and
 * answers the newest mail of the conversation.
 */
async function answerWeb(id: string, kind: AnswerKind): Promise<void> {
  const s = useStore.getState()
  const m = await s.loadMailBody(id, true)
  if (!m) return s.showToast('This mail could not be opened', { tone: 'error' })
  const box = s.mail.boxes.find((b) => b.id === m.mailbox_id)
  if (kind === 'forward') {
    const going = s.mail.drafts.find((d) => d.state === 'writing' && d.forward === id)
    if (going) return s.resumeMail(going.id)
    // The page puts the old mail and its files under it by itself.
    s.startMail({
      mailboxId: m.mailbox_id,
      subject: forwardSubject(m.subject),
      forward: id,
      forwardFiles: (m.attachments ?? []).filter((a) => !a.inline).map((a) => a.name),
    })
    return
  }
  const all = kind === 'replyAll'
  const people = replyPeople(m, box?.email ?? '', all)
  const started = s.mail.drafts.find((d) => d.state === 'writing' && d.replyTo === id)
  if (started) {
    s.patchDraft(started.id, { ...people, replyAll: all })
    return s.resumeMail(started.id)
  }
  s.startMail({
    mailboxId: m.mailbox_id,
    ...people,
    subject: replySubject(m.subject),
    replyTo: id,
    replyAll: all,
  })
}

/** The formatted text of a mail; empty when it has none, null when it could not be read. */
const editable = (id: string): Promise<string | null> =>
  getClient()
    .mail.editable(id)
    .catch((e: unknown) => (e instanceof ApiError && e.status === 404 ? '' : null))

/**
 * The old mail under an answer with its formatting and pictures. Null when it has none, or when
 * somebody changed the text of it: that is what they want to send.
 */
export async function oldMail(d: MailDraft): Promise<string | null> {
  const id = d.replyTo ?? d.forward
  const old = d.text.slice(quoteStart(d.text)).trim()
  if (!id || !old) return null
  try {
    const m = await getClient().mail.peek(id)
    const when = mailWhen(m.date)
    const was = d.replyTo ? quoteMail(m, when) : forwardText(m, when)
    if (!m.has_html || was.trim() !== old) return null
    const body = await editable(id)
    return body ? quoteHtml(old, body) : null
  } catch {
    return null // The text of it is there.
  }
}

/** Goes on with a draft from the server. Sending or saving it replaces the old one. */
export async function continueDraft(m: MailBody): Promise<void> {
  const s = useStore.getState()
  const open = (): MailDraft | undefined =>
    useStore.getState().mail.drafts.find((d) => d.replaces === m.id)
  const started = open()
  if (started) return s.resumeMail(started.id)
  // Going on with only the text would lose the formatting and pictures that are on the server.
  const html = m.has_html ? await editable(m.id) : ''
  if (html === null) return s.showToast('This mail could not be opened', { tone: 'error' })
  const meanwhile = open()
  if (meanwhile) return s.resumeMail(meanwhile.id)
  const files = (m.attachments ?? []).filter((a) => !a.inline)
  s.startMail({
    mailboxId: m.mailbox_id,
    to: m.to ?? [],
    cc: m.cc ?? [],
    bcc: m.bcc ?? [],
    subject: m.subject,
    text: m.text ?? '',
    ...(html && { html }),
    replaces: m.id,
    ...(files.length > 0 ? { forward: m.id, forwardFiles: files.map((f) => f.name) } : {}),
  })
}

export function openMailto(url: string): void {
  const fields = parseMailto(url)
  if (fields) useStore.getState().startMail(fields)
}

const base64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const url = reader.result as string
      resolve(url.slice(url.indexOf(',') + 1))
    }
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`))
    reader.readAsDataURL(file)
  })

/**
 * For a mail from a web mailbox: with this it goes out with the signature that is in it, or without
 * one when somebody took it away. Else the page puts its own under it.
 */
async function signedHere(d: MailDraft): Promise<Partial<OutgoingMail>> {
  const s = useStore.getState()
  if (!d.signature || s.mail.boxes.find((b) => b.id === d.mailboxId)?.kind !== 'web') return {}
  await s.mailSignature(d.mailboxId)
  const signHtml = useStore.getState().mail.signs[d.mailboxId] ?? ''
  return {
    // One that was never open in the editor is still only text.
    html: wrapMail(d.html ?? draftHtml(d.text, d.signature, signHtml)),
    signed: true,
    sign_edited: d.signEdited,
  }
}

async function outgoing(d: MailDraft): Promise<OutgoingMail> {
  return {
    mailbox_id: d.mailboxId,
    to: d.to,
    cc: d.cc,
    bcc: d.bcc,
    subject: d.subject,
    text: d.text,
    ...(d.html !== undefined && { html: wrapMail(d.html) }),
    ...(await signedHere(d)),
    reply_to_id: d.replyTo,
    reply_all: d.replyAll,
    forward_id: d.forward,
    draft_id: d.replaces,
    remind_days: d.remindDays,
    files: await Promise.all(
      d.files.map(async (f) => ({
        name: f.name,
        type: f.type || 'application/octet-stream',
        data: await base64(f),
      })),
    ),
  }
}

const draftOf = (id: string): MailDraft | undefined =>
  useStore.getState().mail.drafts.find((d) => d.id === id)

const timers = new Map<string, ReturnType<typeof setTimeout>>()

/** Sends a draft, after the time to take it back. The composer closes at once. */
export function sendMail(id: string): void {
  const s = useStore.getState()
  const wait = s.prefs.undoSend * 1000
  useStore.setState((x) => ({ mail: { ...x.mail, composing: null } }))
  if (wait === 0) return void deliver(id)
  s.patchDraft(id, { state: 'held', sendAt: Date.now() + wait, problem: undefined })
  timers.set(
    id,
    setTimeout(() => void deliver(id), wait),
  )
  s.showToast(`Sending in ${s.prefs.undoSend} seconds`, { undo: () => takeBack(id) })
}

/** Opens a held mail again. Too late once the core has it. */
export function takeBack(id: string): void {
  const s = useStore.getState()
  if (draftOf(id)?.state !== 'held') return s.showToast('This mail has already gone out')
  clearTimeout(timers.get(id))
  timers.delete(id)
  s.patchDraft(id, { state: 'writing', sendAt: undefined })
  s.resumeMail(id)
}

/** Whether it can have gone out all the same: the core says so, or the core was lost meanwhile. */
const maybeSent = (error: unknown): boolean =>
  error instanceof ApiError ? error.code === 'maybe_sent' : error instanceof TypeError

async function deliver(id: string): Promise<void> {
  const s = useStore.getState()
  const d = draftOf(id)
  timers.delete(id)
  if (!d || d.state === 'sending') return
  s.patchDraft(id, { state: 'sending', sendAt: undefined, problem: undefined })
  try {
    await getClient().mail.send(await outgoing(d))
  } catch (error) {
    const doubt = maybeSent(error)
    s.patchDraft(id, {
      state: 'writing',
      problem: doubt
        ? 'This mail may have been sent already. Look in your sent mail before you send it again.'
        : errorMessage(error, 'The mail could not be sent. Try again.'),
    })
    s.showToast(doubt ? 'Your mail may have been sent' : 'Your mail was not sent', {
      tone: 'error',
      action: { label: 'Open', run: () => useStore.getState().resumeMail(id) },
    })
    return
  }
  forgetOld(d)
  s.dropDraft(id)
  s.showToast('Sent', { tone: 'done' })
}

/** The draft on the server that was sent or saved anew goes to the trash. */
function forgetOld(d: MailDraft): void {
  if (!d.replaces) return
  getClient()
    .mail.move([d.replaces], { role: 'trash' })
    .catch(() => undefined)
}

/** Puts a draft in the drafts folder of its mailbox, where other mail programs see it too. */
export async function saveToServer(id: string): Promise<void> {
  const s = useStore.getState()
  const d = draftOf(id)
  if (!d) return
  await getClient().mail.saveDraft(await outgoing(d))
  forgetOld(d)
  s.dropDraft(id)
  s.showToast('Saved in your drafts', { tone: 'done' })
}

const plannedPart = (p: PlannedMail): NonNullable<MailDraft['planned']> => ({
  id: p.id,
  rev: p.rev,
  at: p.send_at,
  waiting: p.state === 'waiting',
  ...(p.state === 'review' && { review: true }),
  files: p.files.map(({ name, size }) => ({ name, size })),
  keep: p.files.map((_, i) => i),
})

const CHANGED =
  'Your AI agent changed this mail in the meantime. Save or send it to use your version, or throw yours away to see the other one.'

/** Goes on with a mail from the outbox. It goes out as it was until the change is saved. */
export async function changePlanned(listed: Pick<PlannedMail, 'id' | 'rev'>): Promise<void> {
  const s = useStore.getState()
  const open = s.mail.drafts.find((d) => d.planned?.id === listed.id)
  if (open?.planned?.rev === listed.rev) return s.resumeMail(open.id)
  // A list leaves out the formatting.
  const p = await getClient()
    .mail.planned(listed.id)
    .catch(() => null)
  if (!p) return s.showToast('This mail could not be opened', { tone: 'error' })
  const started = useStore.getState().mail.drafts.find((d) => d.planned?.id === p.id)
  if (started?.planned?.rev === p.rev) return s.resumeMail(started.id)
  if (started && p.state === 'review' && !isUntouched(started)) {
    // What somebody typed here does not go away because an agent changed the mail too.
    s.patchDraft(started.id, { planned: plannedPart(p), problem: CHANGED })
    return s.resumeMail(started.id)
  }
  if (started) s.dropDraft(started.id)
  s.startMail({
    mailboxId: p.mailbox_id,
    to: p.mail.to ?? [],
    cc: p.mail.cc ?? [],
    bcc: p.mail.bcc ?? [],
    subject: p.mail.subject,
    text: p.mail.text,
    ...(p.mail.html && { html: p.mail.html }),
    replyTo: p.mail.reply_to_id || undefined,
    remindDays: p.mail.remind_days || undefined,
    planned: plannedPart(p),
  })
}

/** Gives a draft to the outbox for a moment later. Throws when the core refuses it. */
export async function planMail(id: string, at: number): Promise<void> {
  const s = useStore.getState()
  const d = draftOf(id)
  if (!d) return
  const planned = await getClient().mail.plan(await outgoing(d), at)
  s.dropDraft(id)
  s.showToast(`Goes out ${formatWake(at, Date.now())}`, {
    undo: () =>
      void getClient()
        .mail.cancelPlanned(planned.id, false)
        .then(
          () => s.restoreDraft({ ...d, state: 'writing', problem: undefined }),
          (e: unknown) => s.showToast(errorMessage(e), { tone: 'error' }),
        ),
  })
  forgetOld(d)
}

/** Drafts of prepared mail that are being saved now. */
const saving = new Set<string>()

/** Gives the core the mail as it is in the composer. */
async function storePlanned(d: MailDraft, send_at?: number): Promise<PlannedMail> {
  const { mail } = getClient()
  const { planned } = d
  if (!planned) throw new Error('This mail is not in the outbox')
  saving.add(d.id)
  try {
    return await mail.changePlanned(planned.id, {
      mail: await outgoing(d),
      keep_files: planned.keep,
      rev: planned.rev,
      send_at,
    })
  } catch (error) {
    const now = planned.review ? await mail.planned(planned.id).catch(() => null) : null
    if (!now || now.rev === planned.rev) throw error
    useStore.getState().patchDraft(d.id, { planned: plannedPart(now) })
    throw new Error(CHANGED, { cause: error })
  } finally {
    saving.delete(d.id)
  }
}

/**
 * Keeps what somebody changed in a prepared mail when they leave it, so that their agent does not send
 * the version from before.
 */
export async function keepPrepared(id: string): Promise<void> {
  const s = useStore.getState()
  const d = draftOf(id)
  if (!d?.planned?.review || saving.has(id) || d.state !== 'writing' || isUntouched(d)) return
  try {
    const saved = await storePlanned(d)
    const now = draftOf(id)
    if (!now) return
    // Somebody went on with it in the meantime.
    if (useStore.getState().mail.composing === id || now.text !== d.text || now.html !== d.html)
      s.patchDraft(id, { files: [], planned: plannedPart(saved) })
    else s.dropDraft(id)
  } catch (error) {
    s.patchDraft(id, { problem: errorMessage(error, 'Your changes were not saved. Try again.') })
    s.showToast('Your changes to the mail were not saved', {
      tone: 'error',
      action: { label: 'Open', run: () => useStore.getState().resumeMail(id) },
    })
  }
}

/** Saves a change of a mail in the outbox, for its own time, another one, or to go out now. */
export async function savePlanned(id: string, when?: number | 'now'): Promise<void> {
  const s = useStore.getState()
  const d = draftOf(id)
  if (!d?.planned) return
  const { planned } = d
  const saved = await storePlanned(d, typeof when === 'number' ? when : undefined)
  // From here on a second try has to be about the mail as it is now.
  s.patchDraft(id, {
    files: [],
    planned: {
      ...planned,
      rev: saved.rev,
      files: saved.files,
      keep: saved.files.map((_, i) => i),
    },
  })
  if (when === 'now') await getClient().mail.sendPlanned(planned.id, saved.rev)
  s.dropDraft(id)
  s.showToast(
    when === 'now'
      ? 'Sent'
      : saved.state === 'review'
        ? 'Saved'
        : `Goes out ${formatWake(saved.send_at, Date.now())}`,
    { tone: 'done' },
  )
}
