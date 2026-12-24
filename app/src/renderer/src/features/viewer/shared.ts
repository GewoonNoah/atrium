import { useCallback, useEffect, useRef, useState } from 'react'
import { getClient } from '@/api/session'
import type { Message, NetworkID, SharedKind } from '@/api/types'
import { onMessageChange } from '@/lib/arrivals'
import { linkify } from '@/lib/links'
import { errorMessage } from '../dialogs/kit'
import { isVisual } from './kind'

const PAGE = 90
/** The most that the core gives at once, for when everything is wanted. */
const ALL_PAGE = 200

export interface Found {
  /** What was asked, so an answer to an earlier question is not shown under a new one. */
  key: string
  messages: Message[]
  cursor: string
}

export interface Question {
  kind: SharedKind
  q: string
  network?: NetworkID | ''
  /** Only these chats; without them all chats, and nothing new is added while looking. */
  chatIds?: string[]
}

const asQuery = ({ kind, q, network, chatIds }: Question) => ({
  kind,
  q,
  network: network || undefined,
  chat_ids: chatIds?.join(','),
})

/** Whether a message belongs in the list of one kind, as the core decides it. */
export function carries(m: Message, kind: SharedKind): boolean {
  if (kind === 'media') return m.attachments.some(isVisual)
  if (kind === 'files')
    return m.attachments.some((a) => a.kind === 'file' || (a.kind === 'audio' && !a.voice))
  return (m.previews?.length ?? 0) > 0 || linkify(m.text).some((part) => part.type === 'link')
}

/**
 * The list after a message changed. With chats to follow, one that is new in them comes in, unless it
 * is older than what is loaded: then a later page brings it.
 */
export function withChange(
  found: Found,
  message: Message,
  follow?: { chatIds: string[]; kind: SharedKind },
): Found {
  const known = found.messages.some((m) => m.id === message.id)
  if (known) {
    const messages = message.deleted
      ? found.messages.filter((m) => m.id !== message.id)
      : found.messages.map((m) => (m.id === message.id ? message : m))
    return { ...found, messages }
  }
  const oldest = found.messages.at(-1)?.timestamp ?? Infinity
  if (
    !follow?.chatIds.includes(message.chat_id) ||
    message.deleted ||
    message.status === 'pending' ||
    (found.cursor && message.timestamp < oldest) ||
    !carries(message, follow.kind)
  )
    return found
  const messages = [message, ...found.messages].sort((a, b) => b.timestamp - a.timestamp)
  return { ...found, messages }
}

/** Every page of one question, for what has to have all of it. */
export async function allShared(question: Question): Promise<Message[]> {
  const out: Message[] = []
  let cursor = ''
  do {
    const page = await getClient().shared({ ...asQuery(question), limit: ALL_PAGE, cursor })
    out.push(...page.messages)
    cursor = page.next_cursor
  } while (cursor)
  return out
}

/** The pages that came in for one question, and a way to get the next one. */
export function useShared(kind: SharedKind, q: string, network: NetworkID | '' = '', chats = '') {
  const key = JSON.stringify([kind, q, network, chats])
  const [found, setFound] = useState<Found | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [again, setAgain] = useState(0)
  const busy = useRef(false)
  const question = useCallback(
    (): Question => ({ kind, q, network, chatIds: chats ? chats.split(',') : undefined }),
    [kind, q, network, chats],
  )

  useEffect(() => {
    let live = true
    busy.current = true
    setError(null)
    getClient()
      .shared({ ...asQuery(question()), limit: PAGE })
      .then(
        (page) => live && setFound({ key, messages: page.messages, cursor: page.next_cursor }),
        (e: unknown) => live && setError(errorMessage(e, 'This could not be loaded')),
      )
      .finally(() => {
        if (live) busy.current = false
      })
    return () => {
      live = false
    }
  }, [key, question, again])

  // An old photo that comes in is in none of the open chats, so it is changed here.
  useEffect(() => {
    // What a search finds is for the core to say.
    const follow = chats && !q ? { chatIds: chats.split(','), kind } : undefined
    return onMessageChange((message) =>
      setFound((f) => (f && f.key === key ? withChange(f, message, follow) : f)),
    )
  }, [key, kind, q, chats])

  const next = useCallback((): void => {
    if (busy.current || !found?.cursor || found.key !== key) return
    busy.current = true
    getClient()
      .shared({ ...asQuery(question()), limit: PAGE, cursor: found.cursor })
      .then(
        (page) =>
          setFound((f) => {
            if (f?.key !== key || f.cursor !== found.cursor) return f
            const known = new Set(f.messages.map((m) => m.id))
            const more = page.messages.filter((m) => !known.has(m.id))
            return { key, messages: [...f.messages, ...more], cursor: page.next_cursor }
          }),
        (e: unknown) => setError(errorMessage(e, 'This could not be loaded')),
      )
      .finally(() => {
        busy.current = false
      })
  }, [found, key, question])

  return {
    found: found?.key === key ? found : null,
    error,
    next,
    retry: () => (found?.key === key ? (setError(null), next()) : setAgain((n) => n + 1)),
  }
}
