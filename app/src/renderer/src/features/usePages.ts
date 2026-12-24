import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { Message } from '@/api/types'
import { onMessageChange } from '@/lib/arrivals'
import { errorMessage } from './dialogs/kit'

interface Found {
  /** What was asked, so an answer to an earlier question is not shown under a new one. */
  key: string
  messages: Message[]
  cursor: string
}

type Load = (cursor?: string) => Promise<{ messages: Message[]; next_cursor: string }>

/**
 * Messages of all chats that come in page by page, and a way to get the next page. `key` is the
 * question in words. A new message that `belongs` answers yes to makes it ask again.
 */
export function usePages(key: string, load: Load, belongs?: (message: Message) => boolean) {
  const [found, setFound] = useState<Found | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [again, setAgain] = useState(0)
  const busy = useRef(false)
  const latest = useRef({ load, belongs })
  useEffect(() => {
    latest.current = { load, belongs }
  })

  useEffect(() => {
    let live = true
    busy.current = true
    setError(null)
    latest.current
      .load()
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
  }, [key, again])

  // A message that is in none of the open chats changes here.
  const shown = useRef<Message[]>([])
  useEffect(() => {
    shown.current = found?.messages ?? []
  }, [found])
  useEffect(
    () =>
      onMessageChange((message) => {
        if (!shown.current.some((m) => m.id === message.id)) {
          if (!message.deleted && latest.current.belongs?.(message)) setAgain((n) => n + 1)
          return
        }
        setFound(
          (f) =>
            f && {
              ...f,
              messages: message.deleted
                ? f.messages.filter((m) => m.id !== message.id)
                : f.messages.map((m) => (m.id === message.id ? message : m)),
            },
        )
      }),
    [],
  )

  const next = useCallback((): void => {
    if (busy.current || !found?.cursor || found.key !== key) return
    busy.current = true
    latest.current
      .load(found.cursor)
      .then(
        (page) =>
          setFound((f) =>
            f?.key === key && f.cursor === found.cursor
              ? { key, messages: [...f.messages, ...page.messages], cursor: page.next_cursor }
              : f,
          ),
        (e: unknown) => setError(errorMessage(e, 'This could not be loaded')),
      )
      .finally(() => {
        busy.current = false
      })
  }, [found, key])

  return {
    found: found?.key === key ? found : null,
    error,
    next,
    retry: () => (found?.key === key ? (setError(null), next()) : setAgain((n) => n + 1)),
  }
}

/** For the element after the last item: the next page comes in before it is in view. */
export function useEnd(next: () => void, stop: boolean): RefObject<HTMLDivElement | null> {
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = end.current
    if (!el || stop) return
    const watcher = new IntersectionObserver(([entry]) => entry?.isIntersecting && next(), {
      rootMargin: '800px',
    })
    watcher.observe(el)
    return () => watcher.disconnect()
  }, [next, stop])
  return end
}
