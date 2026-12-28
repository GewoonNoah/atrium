import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * The page of a web mailbox exists once, so of all pages of Atrium that would show one, in other
 * windows or in a split screen, only the last one does.
 */
const CHANNEL = 'atrium-mail-web'

/** Whether another page shows it now, and how to get it here. */
export function useOneWebPage(on: boolean): { elsewhere: boolean; take: () => void } {
  const [elsewhere, setElsewhere] = useState(false)
  const channel = useRef<BroadcastChannel | null>(null)
  useEffect(() => {
    if (!on || typeof BroadcastChannel !== 'function') return
    const own = new BroadcastChannel(CHANNEL)
    channel.current = own
    own.onmessage = () => setElsewhere(true)
    own.postMessage(null)
    return () => {
      channel.current = null
      own.close()
    }
  }, [on])
  const take = useCallback(() => {
    channel.current?.postMessage(null)
    setElsewhere(false)
  }, [])
  return { elsewhere, take }
}
