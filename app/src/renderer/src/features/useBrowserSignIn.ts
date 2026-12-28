import { useCallback, useEffect, useRef, useState } from 'react'
import { td } from '@/lib/i18n'

const LOOK_MS = 1000

interface Calls<Ask, State> {
  start: (ask: Ask) => Promise<{ id: string; url: string }>
  look: (id: string) => Promise<State>
  cancel: (id: string) => Promise<void>
}

/**
 * Lets a person sign in at a service in their own browser and waits until that is done. Gives null
 * when they stopped waiting. `calls` has to stay the same between renders.
 */
export function useBrowserSignIn<Ask, State extends { state: string; error?: string }>(
  calls: Calls<Ask, State>,
) {
  const [waiting, setWaiting] = useState(false)
  const current = useRef<string | null>(null)

  const stop = useCallback((): void => {
    const id = current.current
    current.current = null
    setWaiting(false)
    if (id) void calls.cancel(id).catch(() => undefined)
  }, [calls])
  useEffect(() => stop, [stop])

  const signIn = useCallback(
    async (ask: Ask): Promise<State | null> => {
      const { id, url } = await calls.start(ask)
      current.current = id
      setWaiting(true)
      window.open(url, '_blank', 'noopener')
      try {
        while (current.current === id) {
          await new Promise((resolve) => setTimeout(resolve, LOOK_MS))
          if (current.current !== id) return null
          const now = await calls.look(id)
          if (now.state === 'failed') throw new Error(td(now.error ?? 'That did not work'))
          if (now.state === 'done') return now
        }
        return null
      } finally {
        if (current.current === id) {
          current.current = null
          setWaiting(false)
        }
      }
    },
    [calls],
  )

  return { waiting, signIn, stop }
}
