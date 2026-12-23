import { createElement, useEffect, useState, type ComponentType } from 'react'

type Load = () => Promise<unknown>

const waiting = new Set<Load>()

/**
 * A screen that is not part of the first picture. Its code is in a file of its own, so the window
 * opens without reading it, and `loadLater` fetches it once the inbox is there. From then on it
 * shows in the same frame, which is why this is not React.lazy: that always draws nothing first.
 * When the code cannot be fetched, `failed` shows in its place.
 */
export function later<P extends object>(
  load: () => Promise<ComponentType<P>>,
  failed?: ComponentType,
): ComponentType<P> {
  let ready: ComponentType<P> | null = null
  let busy: Promise<void> | null = null
  const fetch = (): Promise<void> =>
    (busy ??= load().then(
      (component) => {
        ready = component
      },
      (error: unknown) => {
        busy = null // the next time it is asked for tries again
        throw error
      },
    ))
  waiting.add(fetch)

  return function Later(props: P) {
    const [, setReady] = useState(ready !== null)
    const [broken, setBroken] = useState(false)
    useEffect(() => {
      // It can have come in between drawing nothing and this moment.
      if (ready) {
        setReady(true)
        return
      }
      let gone = false
      fetch()
        .then(() => !gone && setReady(true))
        .catch((error: unknown) => {
          console.error('Could not load a screen', error)
          if (!gone) setBroken(true)
        })
      return () => {
        gone = true
      }
    }, [])
    if (ready) return createElement(ready, props)
    return broken && failed ? createElement(failed) : null
  }
}

/** Fetches every screen that was left out, one at a time and only while the window has nothing to do. */
export function loadLater(): void {
  // Safari does not have it everywhere.
  const idle: (run: () => void, options: { timeout: number }) => unknown =
    typeof requestIdleCallback === 'function' ? requestIdleCallback : (run) => setTimeout(run, 200)
  const next = (): void => {
    const [load] = waiting
    if (!load) return
    waiting.delete(load)
    idle(
      () =>
        void load()
          .catch(() => undefined)
          .then(next),
      { timeout: 2000 },
    )
  }
  next()
}
