import { useEffect, useRef, useState, type RefObject } from 'react'
import { getClient } from '@/api/session'
import type { Attachment, Message } from '@/api/types'
import { comesWhenSeen } from './thread-parts/missing'

/** Asks the core for a file that is not here. What comes in arrives with the message. */
export function useFetch(message: Message, a: Attachment) {
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState('')
  const fetchIt = (): void => {
    if (!a.retry_ref) return
    setAsking(true)
    setError('')
    getClient()
      .retryMedia(message.id, a.retry_ref)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not download it'))
      .finally(() => setAsking(false))
  }
  return { asking, error, fetchIt }
}

/** An old photo or sticker comes when someone looks at it, which is longer than scrolling past. */
export function useFetchWhenSeen<T extends HTMLElement>(
  a: Attachment,
  { error, fetchIt }: { error: string; fetchIt: () => void },
): { place: RefObject<T | null>; waits: boolean } {
  const place = useRef<T>(null)
  const waits = comesWhenSeen(a) && !error
  const latest = useRef(fetchIt)
  useEffect(() => {
    latest.current = fetchIt
  })
  useEffect(() => {
    const el = place.current
    if (!waits || !el) return
    let timer = 0
    const watcher = new IntersectionObserver(([entry]) => {
      window.clearTimeout(timer)
      if (entry?.isIntersecting) timer = window.setTimeout(() => latest.current(), 500)
    })
    watcher.observe(el)
    return () => {
      window.clearTimeout(timer)
      watcher.disconnect()
    }
  }, [waits])
  return { place, waits }
}
