import { ApiError } from '@/api/client'
import { getClient } from '@/api/session'
import type { MailBody, OutgoingMail, PlannedMail } from '@/api/mail'
import {
  addPeople,
  forwardSubject,
  forwardText,
  parseMailto,
  quoteMail,
  replyPeople,
  replySubject,
  webMailOf,
} from '@/lib/mail'
import type { MailDraft } from '@/lib/mailDrafts'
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
  // The page of a web mailbox sends with its own signature and drafts, so the answer is written there.
  if (webMailOf(id)) return s.openInPage(id, kind)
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

/** Goes on with a draft from the server. Sending or saving it replaces the old one. */
export function continueDraft(m: MailBody): void {
  const s = useStore.getState()
  const started = s.mail.drafts.find((d) => d.replaces === m.id)
  if (started) return s.resumeMail(started.id)
  const files = (m.attachments ?? []).filter((a) => !a.inline)
  s.startMail({
    mailboxId: m.mailbox_id,
    to: m.to ?? [],
    cc: m.cc ?? [],
    bcc: m.bcc ?? [],
    subject: m.subject,
    text: m.text ?? '',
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

async function outgoing(d: MailDraft): Promise<OutgoingMail> {
  return {
    mailbox_id: d.mailboxId,
    to: d.to,
    cc: d.cc,
    bcc: d.bcc,
    subject: d.subject,
    text: d.text,
    reply_to_id: d.replyTo,
    forward_id: d.forward,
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
  s.showToast('Sent')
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
  s.showToast('Saved in your drafts')
}

/** Goes on with a mail from the outbox. It goes out as it was until the change is saved. */
export function changePlanned(p: PlannedMail): void {
  const s = useStore.getState()
  const started = s.mail.drafts.find((d) => d.planned?.id === p.id)
  if (started?.planned?.rev === p.rev) return s.resumeMail(started.id)
  if (started) s.dropDraft(started.id)
  s.startMail({
    mailboxId: p.mailbox_id,
    to: p.mail.to ?? [],
    cc: p.mail.cc ?? [],
    bcc: p.mail.bcc ?? [],
    subject: p.mail.subject,
    text: p.mail.text,
    replyTo: p.mail.reply_to_id || undefined,
    remindDays: p.mail.remind_days || undefined,
    planned: {
      id: p.id,
      rev: p.rev,
      at: p.send_at,
      waiting: p.state === 'waiting',
      files: p.files.map(({ name, size }) => ({ name, size })),
      keep: p.files.map((_, i) => i),
    },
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

/** Saves a change of a mail in the outbox, for its own time, another one, or to go out now. */
export async function savePlanned(id: string, when?: number | 'now'): Promise<void> {
  const s = useStore.getState()
  const d = draftOf(id)
  if (!d?.planned) return
  const { mail } = getClient()
  const { planned } = d
  const saved = await mail.changePlanned(planned.id, {
    mail: await outgoing(d),
    keep_files: planned.keep,
    rev: planned.rev,
    send_at: typeof when === 'number' ? when : undefined,
  })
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
  if (when === 'now') await mail.sendPlanned(planned.id)
  s.dropDraft(id)
  s.showToast(when === 'now' ? 'Sent' : `Goes out ${formatWake(saved.send_at, Date.now())}`)
}
