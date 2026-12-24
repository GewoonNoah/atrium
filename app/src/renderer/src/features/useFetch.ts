import { useEffect, useRef, useState, type RefObject } from 'react'
import { getClient } from '@/api/session'
import type { Attachment, Message } from '@/api/types'
import { comesWhenSeen } from './thread-parts/missing'

/** Asks the core for a file that is not here. What comes in arrives with the message. */
export function useFetch(message: Message, a: Attachment) {
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState('')
  // Being seen and a press can come together: one request is enough.
  const busy = useRef(false)
  const fetchIt = (): void => {
    if (!a.retry_ref || busy.current) return
    busy.current = true
    setAsking(true)
    setError('')
    getClient()
      .retryMedia(message.id, a.retry_ref)
      // What the core answers is meant for programs.
      .catch(() => setError('Could not download it'))
      .finally(() => {
        busy.current = false
        setAsking(false)
      })
  }
  return { asking, error, fetchIt }
}

/** How long something must be in view, or close to it, before it is fetched: not for scrolling past. */
const LOOKED_AT = 150
/** Starts a bit before it is on the screen. Without support it starts when it is seen. */
const AHEAD: IntersectionObserverInit & { scrollMargin: string } = { scrollMargin: '600px 0px' }

/** True from when an element gets close to the screen: what it shows is not loaded before that. */
export function useNear<T extends HTMLElement>(margin = 300) {
  const place = useRef<T>(null)
  const [near, setNear] = useState(false)
  useEffect(() => {
    const el = place.current
    if (near || !el) return
    const options = { scrollMargin: `${margin}px 0px` } as IntersectionObserverInit
    const watcher = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setNear(true)
    }, options)
    watcher.observe(el)
    return () => watcher.disconnect()
  }, [near, margin])
  return { place, near }
}

/** Runs once each time someone gets to an element. Answers how to stop watching. */
export function whenSeen(el: Element, run: () => void): () => void {
  let timer = 0
  const watcher = new IntersectionObserver((entries) => {
    window.clearTimeout(timer)
    if (entries.at(-1)?.isIntersecting) timer = window.setTimeout(run, LOOKED_AT)
  }, AHEAD)
  watcher.observe(el)
  return () => {
    window.clearTimeout(timer)
    watcher.disconnect()
  }
}

/** An old photo or voice message comes when someone looks at it, which is longer than scrolling past. */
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
    return whenSeen(el, () => latest.current())
  }, [waits])
  return { place, waits }
}
