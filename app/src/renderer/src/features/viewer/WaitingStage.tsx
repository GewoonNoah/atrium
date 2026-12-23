import { CloudDownload } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { getClient } from '@/api/session'
import type { Attachment, Message } from '@/api/types'
import { useStore } from '@/store'
import type { MediaItem } from '@/store/types'
import { formatFileSize } from '@/lib/time'
import { LARGE, whyNotHere } from '../thread-parts/missing'

const LOOK_AGAIN = 1500

/**
 * The attachment as it is now. A file that was not here when the viewer opened comes in while you
 * look at it; a message from far back is not in the store, so that one is asked for.
 */
export function useFresh(item: MediaItem | undefined): Attachment | undefined {
  const message = item?.message
  const at = item ? message!.attachments.indexOf(item.attachment) : -1
  const live = useStore((s) =>
    message && item?.attachment.state
      ? s.messages[message.chat_id]?.find((m) => m.id === message.id)
      : undefined,
  )
  const [asked, setAsked] = useState<Message | null>(null)
  const mine = asked && asked.id === message?.id ? asked : undefined
  const now = (at >= 0 && (live ?? mine)?.attachments[at]) || item?.attachment
  const poll = !!message && !live && now?.state !== undefined
  const id = message?.id
  useEffect(() => {
    if (!poll || !id) return
    const timer = setInterval(() => {
      getClient()
        .message(id)
        .then(setAsked, () => undefined)
    }, LOOK_AGAIN)
    return () => clearInterval(timer)
  }, [poll, id])
  return now
}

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
  const why = whyNotHere(a, message.network)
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
  const byItself = a.state === 'on_demand' && (a.size ?? 0) <= LARGE
  useEffect(() => {
    if (!byItself) return
    // Not for one that is only passed on the way to another.
    const timer = setTimeout(() => latest.current(), 250)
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
