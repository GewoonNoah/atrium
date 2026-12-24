import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import type { Message } from '@/api/types'
import { onMessageChange } from '@/lib/arrivals'
import type { MediaItem } from '@/store/types'

/** Where in its message an item is. A file that arrives keeps its place, while its id changes. */
function placeOf({ attachment: a, message }: MediaItem): number {
  const at = message.attachments.indexOf(a)
  if (at >= 0) return at
  return message.attachments.findIndex((b) => b.id === a.id && b.retry_ref === a.retry_ref)
}

/**
 * The items with what a changed message says about them; the same list when it says nothing. An
 * answer that was asked for can be older than a change, so it only takes `arrivals`: files that
 * were waited for and are here.
 */
export function applyMessage(items: MediaItem[], message: Message, arrivals = false): MediaItem[] {
  let changed = false
  const next = items.map((item) => {
    if (item.message.id !== message.id) return item
    const attachment = message.attachments[placeOf(item)]
    // A deleted message has nothing left: what was opened stays on the screen.
    if (!attachment) return item
    if (arrivals && (!item.attachment.state || attachment.state)) return item
    changed = true
    return { attachment, message }
  })
  return changed ? next : items
}

/**
 * What the viewer walks through, as it is now. Every change is announced, also for messages that are
 * in no open chat, so nothing has to be asked again and again.
 */
export function useLiveItems(given: MediaItem[], at: number): MediaItem[] {
  const [live, setLive] = useState({ given, items: given })
  if (live.given !== given) setLive({ given, items: given })
  const { items } = live

  useEffect(
    () =>
      onMessageChange((message) =>
        setLive((l) => {
          const items = applyMessage(l.items, message)
          return items === l.items ? l : { ...l, items }
        }),
      ),
    [],
  )

  // A list can be older than the file, when its change was missed. So one look at what is opened.
  const item = items[at]
  const id = item?.message.id
  const place = item ? placeOf(item) : -1
  const waiting = !!item?.attachment.state
  useEffect(() => {
    if (!waiting || !id) return
    let open = true
    getClient()
      .message(id)
      .then(
        (message) => {
          if (!open) return
          setLive((l) => {
            const items = applyMessage(l.items, message, true)
            return items === l.items ? l : { ...l, items }
          })
        },
        () => undefined,
      )
    return () => {
      open = false
    }
  }, [id, place, waiting])

  return items
}
