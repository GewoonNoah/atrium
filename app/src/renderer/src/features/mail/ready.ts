import { create } from 'zustand'
import { getClient } from '@/api/session'
import type { Mailbox, MailBody, MailMessage } from '@/api/mail'
import { hasSecret } from '@/lib/helper'
import { newTxnId } from '@/lib/id'
import { quoteMail, replyPeople, replySubject } from '@/lib/mail'
import { answerAhead, conversationAsText } from '@/lib/mailAi'
import { isReadyAnswer, mayWantAnswer, readAnswer } from '@/lib/mailAnswers'
import { loadAnswersAhead, saveAnswersAhead } from '@/lib/mailPrefs'
import { addSignature, ownText } from '@/lib/mailText'
import { useStore } from '@/store'
import { errorMessage } from '../dialogs/kit'
import { mailWhen } from './compose'

/**
 * Answers that the person's own AI service writes ahead. They become drafts on this computer and
 * wait under "Answers ready". Nothing here sends anything: only the person does.
 */

interface AnswerState {
  /** New mail gets an answer by itself. */
  ahead: boolean
  /** Mail that waits for its answer, the first one is being written. */
  busy: readonly string[]
  /** Mail that turned out to need no answer; it is not offered again until the next start. */
  skipped: readonly string[]
  /** Why the last one did not work. */
  problem: string | null
  setAhead(on: boolean): void
}

export const useAnswers = create<AnswerState>()((set) => ({
  ahead: loadAnswersAhead(),
  busy: [],
  skipped: [],
  problem: null,
  setAhead: (ahead) => {
    saveAnswersAhead(ahead)
    set({ ahead })
  },
}))

/** How much of the conversation goes along, and how many mails for the tone. */
const MAX_PARTS = 6
const MAX_EARLIER = 3
const EARLIER_CHARS = 1500
/** More than this nobody reads; new mail then waits until some are gone. */
const MAX_READY = 20
/** New mail costs money at an AI service, so there is an end to it. */
const MAX_A_DAY = 40
const DAY = 86_400_000
export const MAX_AT_ONCE = 10

export type Outcome = 'made' | 'had' | 'none'

const answerTo = (id: string) => useStore.getState().mail.drafts.find((d) => d.replyTo === id)

const ownAddresses = (): Set<string> =>
  new Set(useStore.getState().mail.boxes.map((b) => b.email.toLowerCase()))

/** What the sender calls the person. A mailbox often has a name such as "Work". */
const nameIn = (m: MailBody, box: Mailbox): string =>
  [...(m.to ?? []), ...(m.cc ?? [])].find((a) => a.email.toLowerCase() === box.email.toLowerCase())
    ?.name ?? `the owner of ${box.email}`

/** What the person wrote to this address before, for how they write to them. */
async function earlierTo(email: string): Promise<string[]> {
  const { mail } = getClient()
  try {
    const page = await mail.list({ role: 'sent', q: `to:${email}`, limit: MAX_EARLIER })
    const bodies = await Promise.all(page.messages.map((m) => mail.peek(m.id)))
    return bodies.map((b) => ownText(b.text ?? '').slice(0, EARLIER_CHARS)).filter(Boolean)
  } catch {
    return [] // It is only for the tone.
  }
}

/** The mails before this one; null when the person answered already. */
async function before(m: MailBody, asked: boolean): Promise<MailBody[] | null> {
  const { mail } = getClient()
  const parts = await mail.conversation(m.id).catch(() => [])
  if (!asked && parts.some((p) => p.mine && p.role !== 'drafts' && p.date > m.date)) return null
  const old = parts
    .filter((p) => p.id !== m.id && p.date <= m.date && p.role !== 'drafts')
    .slice(1 - MAX_PARTS)
  const bodies = await Promise.all(old.map((p) => mail.peek(p.id).catch(() => null)))
  return bodies.filter((b) => b !== null)
}

async function write(id: string, asked: boolean): Promise<Outcome> {
  if (answerTo(id)) return 'had'
  // A look ahead: the mail stays unread.
  const m = await getClient().mail.peek(id)
  const box = useStore.getState().mail.boxes.find((b) => b.id === m.mailbox_id)
  if (!box || (!asked && !mayWantAnswer(m, ownAddresses()))) return 'none'
  const insight = await getClient().mail.insight(id)
  const careful = insight.warnings.some((w) => w.level === 'caution')
  // An answer that is ready invites to send it: not for a mail that may be a trick, or a code.
  if (!asked && (careful || insight.code)) return 'none'
  const old = await before(m, asked)
  if (!old) return 'none'
  const people = replyPeople(m, box.email, false)
  const earlier = await earlierTo(people.to[0]?.email ?? m.from.email)
  const raw = await answerAhead(conversationAsText([...old, m]), earlier, nameIn(m, box))
  const answer = readAnswer(raw)
  if (!answer) return 'none'
  const signature = await useStore.getState().mailSignature(box.id)
  // The page of a web mailbox puts the old mail under an answer by itself.
  const quote = box.kind === 'web' ? '' : quoteMail(m, mailWhen(m.date))
  // Somebody can have started an answer in the meantime. That one counts.
  if (answerTo(id)) return 'had'
  useStore.getState().keepDraft({
    id: newTxnId(),
    mailboxId: box.id,
    ...people,
    bcc: [],
    subject: replySubject(m.subject),
    text: addSignature(answer + quote, signature),
    signature,
    replyTo: id,
    files: [],
    state: 'writing',
    // Not what it says now: closing it would throw it away as a draft in which nothing was written.
    start: '',
    at: Date.now(),
    ai: {
      at: Date.now(),
      from: m.from,
      date: m.date,
      subject: m.subject,
      snippet: m.snippet,
      careful,
    },
  })
  return 'made'
}

interface Job {
  id: string
  asked: boolean
  done: (r: Outcome) => void
  failed: (e: unknown) => void
}
const queue: Job[] = []
let running = false

const showQueue = (): void => useAnswers.setState({ busy: queue.map((j) => j.id) })

/** One at a time: a model on this computer can do no more, and a service counts what it gets. */
async function work(): Promise<void> {
  if (running) return
  running = true
  for (let job = queue[0]; job; job = queue[0]) {
    try {
      const outcome = await write(job.id, job.asked)
      const { id } = job
      useAnswers.setState((s) => ({
        problem: null,
        skipped: outcome === 'none' ? [...s.skipped, id].slice(-500) : s.skipped,
      }))
      job.done(outcome)
    } catch (e) {
      useAnswers.setState({ problem: errorMessage(e, 'The AI service did not answer.') })
      job.failed(e)
    }
    queue.shift()
    showQueue()
  }
  running = false
}

function enqueue(id: string, asked: boolean): Promise<Outcome> {
  return new Promise((done, failed) => {
    if (queue.some((j) => j.id === id)) return done('had')
    queue.push({ id, asked, done, failed })
    showQueue()
    void work()
  })
}

/** Writes an answer to one mail and opens it, for a button. */
export async function prepareAnswer(id: string): Promise<void> {
  const { showToast } = useStore.getState()
  try {
    const outcome = await enqueue(id, true)
    if (outcome === 'none') return showToast('This mail does not seem to need an answer')
    const draft = answerTo(id)
    if (!draft) return
    const { openId, composing } = useStore.getState().mail
    // Who went on to something else keeps that.
    if (openId === id && !composing) useStore.getState().resumeMail(draft.id)
    else
      showToast('An answer is ready', {
        tone: 'done',
        action: { label: 'Open', run: () => useStore.getState().resumeMail(draft.id) },
      })
  } catch (e) {
    showToast(errorMessage(e, 'The AI service did not answer.'), { tone: 'error' })
  }
}

/** Mail that can get an answer and has none yet. */
export const answerable = (list: readonly MailMessage[]): MailMessage[] => {
  const own = ownAddresses()
  const { skipped } = useAnswers.getState()
  return list
    .filter((m) => mayWantAnswer(m, own) && !answerTo(m.id) && !skipped.includes(m.id))
    .slice(0, MAX_AT_ONCE)
}

/** Answers for several mails, for a button. */
export async function prepareAnswers(list: readonly MailMessage[]): Promise<void> {
  const { showToast } = useStore.getState()
  const results = await Promise.allSettled(answerable(list).map((m) => enqueue(m.id, false)))
  const made = results.filter((r) => r.status === 'fulfilled' && r.value === 'made').length
  const failed = results.find((r) => r.status === 'rejected')
  if (failed && made === 0)
    return showToast(errorMessage(failed.reason, 'The AI service did not answer.'), {
      tone: 'error',
    })
  if (made === 0) return showToast('None of these mails seems to need an answer')
  showToast(made === 1 ? '1 answer is ready' : `${made} answers are ready`, {
    tone: 'done',
    action: { label: 'See them', run: () => useStore.getState().openMailPage('ready') },
  })
}

let spent: number[] = []

/** New mail. Only when the person turned it on, and only for mail that a person wrote. */
export async function mailArrived(list: readonly MailMessage[]): Promise<void> {
  if (!useAnswers.getState().ahead) return
  const has = await hasSecret('ai').catch(() => false)
  if (!has) return
  for (const m of answerable(list)) {
    const now = Date.now()
    spent = spent.filter((t) => now - t < DAY)
    const waiting = useStore.getState().mail.drafts.filter(isReadyAnswer).length + queue.length
    if (spent.length >= MAX_A_DAY || waiting >= MAX_READY) return
    spent.push(now)
    // The page says what went wrong; nobody asked for this one just now.
    enqueue(m.id, false).catch(() => undefined)
  }
}
