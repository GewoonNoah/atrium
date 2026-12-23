import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import type { Deliveries } from '@/api/types'

/** Deliveries come in without an event of their own: a big group would send hundreds per message. */
const AGAIN = 3000

/** Who got a message, kept up to date while it shows. Null while loading, or when it is not known. */
export function useDeliveries(messageId: string | null): {
  deliveries: Deliveries | null
  loading: boolean
} {
  const [deliveries, setDeliveries] = useState<Deliveries | null>(null)
  const [loading, setLoading] = useState(messageId !== null)

  useEffect(() => {
    if (!messageId) return
    let open = true
    let timer = 0
    const load = (): void => {
      getClient()
        .deliveries(messageId)
        .then(
          (d) => {
            if (!open) return
            setDeliveries(d)
            setLoading(false)
            timer = window.setTimeout(load, AGAIN)
          },
          // An older core on another computer does not have this. The rest still shows.
          () => open && setLoading(false),
        )
    }
    load()
    return () => {
      open = false
      window.clearTimeout(timer)
    }
  }, [messageId])

  return { deliveries, loading }
}
