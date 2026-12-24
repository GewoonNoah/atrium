import { CloudDownload } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { getClient } from '@/api/session'
import type { Attachment, Message } from '@/api/types'
import { formatFileSize } from '@/lib/time'
import { whyNotHere } from '../thread-parts/missing'
import { DWELL, isSmall, stillComing } from './ahead'

/** A file that is still on the servers or on the phone. A small one is fetched right away. */
export function WaitingStage({
  attachment: a,
  message,
}: {
  attachment: Attachment
  message: Message
}) {
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState('')
  const why = whyNotHere(a)
  const coming = a.state === 'queued' || asking
  const fetchIt = (): void => {
    if (!a.retry_ref) return
    setAsking(true)
    setError('')
    getClient()
      .retryMedia(message.id, a.retry_ref)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not download it'))
      .finally(() => setAsking(false))
  }
  const latest = useRef(fetchIt)
  useEffect(() => {
    latest.current = fetchIt
  })
  // One that waits in the queue already, fetched ahead, is asked again: that moves it to the front.
  const byItself = stillComing(a) && isSmall(a) && !!a.retry_ref
  useEffect(() => {
    if (!byItself) return
    // Not for one that is only passed on the way to another.
    const timer = setTimeout(() => latest.current(), DWELL)
    return () => clearTimeout(timer)
  }, [byItself])

  return (
    <div className="lightbox-stage">
      <div className="viewer-card" role="status">
        {coming || (byItself && !error) ? (
          <>
            <span className="spinner" aria-hidden="true" />
            <p>Downloading…</p>
          </>
        ) : (
          <>
            <span className="viewer-card-icon" aria-hidden="true">
              <CloudDownload size={32} />
            </span>
            {a.size ? <span>{formatFileSize(a.size)}</span> : null}
            {(error || why) && <p>{error || why}</p>}
            {a.retry_ref && (
              <button type="button" className="btn" onClick={fetchIt}>
                {a.state === 'on_demand' ? 'Download' : 'Try again'}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}
