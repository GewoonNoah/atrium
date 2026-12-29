import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { Message } from '@/api/types'
import { canComplete, completeDraft } from '@/lib/complete'
import { toAnswer } from '@/lib/chatAi'
import { useStore } from '@/store'
import { useAiReady } from '../chatActions'
import { errorMessage } from '../dialogs/kit'
import { insertText } from './typing'

/** Somebody who types on needs nothing yet. */
const PAUSE_MS = 600
/** An empty field can wait longer: often a chat is only opened to read it. */
const EMPTY_PAUSE_MS = 1200
/** A service that failed is left alone for a while, and says so once. */
const REST_MS = 60_000
const KEEP = 50

/** Earlier answers, also "nothing fits", so that the same question is not asked twice. */
const known = new Map<string, string | null>()
let restUntil = 0
let told = false

interface Found {
  /** The place that it was for: the chat and its last message. */
  at: string
  /** The whole message, and how much of it was typed when it was asked for. */
  whole: string
  from: number
}

interface Props {
  chatId: string
  text: string
  messages: Message[]
  /** The cursor is at the end of the text in the field, and nothing else is going on there. */
  writing: boolean
  /** The message that is quoted, when there is one. */
  replyTo?: string
  input: RefObject<HTMLTextAreaElement | null>
}

export interface Completion {
  /** What Tab would add, or empty. */
  rest: string
  accept: () => void
  /** Not for this text any more. */
  dismiss: () => void
}

/** Proposes the rest of the message in the field, or a whole answer in an empty one. */
export function useCompletion({
  chatId,
  text,
  messages,
  writing,
  replyTo,
  input,
}: Props): Completion {
  const on = useStore((s) => s.prefs.completeMessages)
  const ready = useAiReady()
  const [found, setFound] = useState<Found | null>(null)
  /** The place and text for which nothing should come: it was hidden, or just taken. */
  const [quiet, setQuiet] = useState('')

  const at = `${chatId}\n${messages.at(-1)?.id ?? ''}\n${replyTo ?? ''}`
  const here = `${at}\n${text}`
  const answer = toAnswer(messages)
  const answering = answer !== null && (!replyTo || replyTo === answer.id)
  const wanted = on && ready && writing && quiet !== here && canComplete(text, answering)
  const fits =
    found !== null &&
    found.at === at &&
    text.length >= found.from &&
    text.length < found.whole.length &&
    found.whole.startsWith(text)
  const rest = wanted && fits ? found.whole.slice(text.length) : ''

  const latest = useRef({ here, at, text, messages, wanted })
  useLayoutEffect(() => {
    latest.current = { here, at, text, messages, wanted }
  })
  /** One question at a time. What came up meanwhile is asked after it, if it still counts. */
  const work = useRef({ live: true, busy: false, next: '' })
  useEffect(() => {
    const mine = work.current
    mine.live = true
    return () => {
      mine.live = false
    }
  }, [])

  const asks = wanted && !fits
  useEffect(() => {
    if (!asks) return
    const ask = async (): Promise<void> => {
      const { current: job } = work
      const now = latest.current
      if (!job.live || !now.wanted || document.visibilityState !== 'visible') return
      const show = (more: string | null): void => {
        if (more && job.live)
          setFound({ at: now.at, whole: now.text + more, from: now.text.length })
      }
      if (known.has(now.here)) return show(known.get(now.here) ?? null)
      if (Date.now() < restUntil) return
      if (job.busy) {
        job.next = now.here
        return
      }
      job.busy = true
      try {
        const more = await completeDraft(now.text, now.messages)
        told = false
        known.set(now.here, more)
        if (known.size > KEEP) known.delete(known.keys().next().value ?? '')
        show(more)
      } catch (error) {
        restUntil = Date.now() + REST_MS
        if (!told && job.live) useStore.getState().showToast(errorMessage(error), { tone: 'error' })
        told = true
      } finally {
        job.busy = false
      }
      const waiting = job.next
      job.next = ''
      if (waiting && waiting === latest.current.here) await ask()
    }
    const timer = setTimeout(() => void ask(), text ? PAUSE_MS : EMPTY_PAUSE_MS)
    return () => clearTimeout(timer)
  }, [asks, here, text])

  return {
    rest,
    accept: () => {
      const el = input.current
      if (!el || !rest) return
      setQuiet(here + rest)
      setFound(null)
      insertText(el, rest, text.length, text.length)
      // The browser does not follow the cursor for a text that a script puts in.
      const box = el.parentElement
      if (box) box.scrollTop = box.scrollHeight
    },
    dismiss: () => {
      setQuiet(here)
      setFound(null)
    },
  }
}
