import type { MailAddress } from '@/api/mail'
import type { AnswerSource } from './mailAnswers'
import { ownWords } from './mailText'

/** A mail that is being written. It lives on this computer until it is sent or saved. */
export interface MailDraft {
  id: string
  mailboxId: string
  to: MailAddress[]
  cc: MailAddress[]
  bcc: MailAddress[]
  subject: string
  text: string
  /** The mail as it is in the editor, with its formatting. Left out until it was open there. */
  html?: string
  /** There is one, but it still has to be read: it is too large to be with the text. */
  rich?: boolean
  /** What somebody wrote themselves, without the signature and the old mail. Goes with `html`. */
  words?: string
  /** The message this answers. */
  replyTo?: string
  /** For an answer from a web mailbox: the page answers everybody. */
  replyAll?: boolean
  /** The message whose files go along, and what those are called. */
  forward?: string
  forwardFiles?: string[]
  /** A draft on the server that this one takes the place of. */
  replaces?: string
  files: File[]
  /** Reminds you when nobody answers in so many days. */
  remindDays?: number
  /** The signature that was put in the text, to know what to change with another sender. */
  signature?: string
  /** They changed it for this mail. */
  signEdited?: boolean
  /** The mail in the outbox that this one changes, and which of its files stay. */
  planned?: {
    id: string
    rev: number
    at: number
    waiting: boolean
    files: { name: string; size: number }[]
    keep: number[]
  }
  /** held: can still be taken back. sending: the core has it. */
  state: 'writing' | 'held' | 'sending'
  /** When a held mail goes out. */
  sendAt?: number
  problem?: string
  /** The AI service wrote this answer ahead; from which mail. */
  ai?: AnswerSource
  /** What it said when it was opened, to know whether something was written. */
  start: string
  at: number
}

const KEY = 'atrium.mail.drafts'

export const draftText = (d: Pick<MailDraft, 'to' | 'cc' | 'bcc' | 'subject' | 'text'>): string =>
  JSON.stringify([d.to, d.cc, d.bcc, d.subject, d.text])

/** What somebody wrote themselves in a draft. */
export const draftWords = (d: Pick<MailDraft, 'text' | 'words' | 'signature'>): string =>
  d.words ?? ownWords(d.text, d.signature).words

/** Nothing would be lost by throwing this one away. */
export const isUntouched = (d: MailDraft): boolean =>
  d.files.length === 0 && d.state === 'writing' && draftText(d) === d.start

const isPeople = (v: unknown): v is MailAddress[] =>
  Array.isArray(v) && v.every((a: unknown) => typeof (a as MailAddress | null)?.email === 'string')

/** Reads what was being written, without the files. A mail that was on its way out says so. */
export function loadMailDrafts(): MailDraft[] {
  let list: unknown
  try {
    list = JSON.parse(localStorage.getItem(KEY) ?? '[]')
  } catch {
    return []
  }
  if (!Array.isArray(list)) return []
  return (list as Partial<MailDraft>[]).flatMap((d) => {
    if (
      typeof d?.id !== 'string' ||
      typeof d.mailboxId !== 'string' ||
      typeof d.text !== 'string' ||
      typeof d.subject !== 'string' ||
      ![d.to, d.cc, d.bcc].every(isPeople)
    )
      return []
    const problem =
      d.state === 'sending'
        ? 'Atrium closed while this was being sent. Look in your sent mail before you send it again.'
        : d.state === 'held'
          ? 'Not sent yet: Atrium closed before this mail went out.'
          : d.problem
    return [
      {
        ...(d as MailDraft),
        start: d.start ?? '',
        at: d.at ?? 0,
        files: [],
        state: 'writing' as const,
        sendAt: undefined,
        problem,
      },
    ]
  })
}

let timer: ReturnType<typeof setTimeout> | undefined
let latest: readonly MailDraft[] = []

export function flushMailDrafts(): void {
  if (timer === undefined) return
  clearTimeout(timer)
  timer = undefined
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify(
        latest.map(({ files: _files, html, ...rest }) => ({
          ...rest,
          ...(html !== undefined && { rich: true }),
        })),
      ),
    )
  } catch {
    // Storage may be full or unavailable; the text then lasts for this session only.
  }
}

/** Writes at most a few times a second, so typing stays light. `now` is for a change of state. */
export function saveMailDrafts(drafts: readonly MailDraft[], now = false): void {
  latest = drafts
  timer ??= setTimeout(flushMailDrafts, 300)
  if (now) flushMailDrafts()
}
