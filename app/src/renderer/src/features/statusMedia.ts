import type { Attachment, Message } from '@/api/types'
import type { StatusGroup } from '@/lib/status'
import { LARGE } from './thread-parts/missing'

/** The photo or video of an update, also when its file is not here yet. */
export const mediaOf = (m: Message): Attachment | undefined =>
  m.attachments.find((a) => a.kind === 'image' || a.kind === 'video')

/** Only prepare a small file. A retry or a large download waits for the viewer. */
export function mediaAhead(message?: Message): Attachment | undefined {
  const file = message && mediaOf(message)
  if (!file || (file.size ?? 0) > LARGE) return
  if (!file.state || (file.state === 'on_demand' && file.retry_ref)) return file
}

// A cover can hold a connection while the core asks Instagram for it. Of the six connections
// to the core, leave one for the refresh and, while watching, two for the story and its cover.
const covers = new Map<HTMLImageElement, string>()
let viewers = 0

function startCovers(): void {
  let places = viewers ? 3 : 5
  for (const [image, src] of covers) {
    if (places-- > 0) {
      if (!image.src) image.src = src
    } else if (image.src) {
      // The core keeps fetching it. The tile keeps its place for when the viewer closes.
      image.removeAttribute('src')
    } else break
  }
}

export function giveViewerPriority(): () => void {
  viewers++
  startCovers()
  return () => {
    viewers--
    // The next person's viewer may take over in this same render.
    queueMicrotask(startCovers)
  }
}

/** A removed image can keep downloading. Free its connection as soon as we move on. */
export function stopOnLeave(image: HTMLImageElement | null): (() => void) | undefined {
  if (!image) return
  return () => {
    // React can attach the ref again without taking the image off the screen.
    queueMicrotask(() => {
      if (!image.isConnected && !image.complete) image.removeAttribute('src')
    })
  }
}

/** Only the tiles wait their turn. The viewer can always ask for its picture right away. */
export function loadTileCover(image: HTMLImageElement, src: string): () => void {
  const previous = image.getAttribute('src')
  if (previous === src && image.complete) return () => undefined
  if (previous && previous !== src) image.removeAttribute('src')
  const done = (): void => {
    image.removeEventListener('load', done)
    image.removeEventListener('error', done)
    // Let the rest of a page that is closing leave the queue first.
    if (covers.delete(image)) queueMicrotask(startCovers)
  }
  image.addEventListener('load', done)
  image.addEventListener('error', done)
  covers.set(image, src)
  startCovers()
  return () => {
    if (covers.has(image) && image.src) image.removeAttribute('src')
    done()
  }
}

/** The core can be asked for this file. Also while it is queued: that may be from before a restart. */
export const fetchable = (a: Attachment): boolean =>
  !!a.retry_ref && ['on_demand', 'queued', 'failed'].includes(a.state ?? '')

type FileRequest = { id: string; ref: string; result: Promise<Message> }

/** One file ahead, shared with the viewer even when the next update belongs to someone else. */
export function storyFiles(request: (id: string, ref: string) => Promise<Message>) {
  let ahead: FileRequest | undefined
  let opening: FileRequest | undefined
  return {
    prepare(id: string, ref: string) {
      if (ahead?.id === id && ahead.ref === ref) return
      const result = request(id, ref)
      ahead = { id, ref, result }
      result.catch(() => {
        if (ahead?.result === result) ahead = undefined
      })
    },
    open(id: string, ref: string, failed: boolean) {
      if (opening?.id === id && opening.ref === ref) return opening.result
      const file = ahead
      ahead = undefined
      const result =
        !failed && file?.id === id && file.ref === ref
          ? file.result.catch(() => request(id, ref))
          : request(id, ref)
      opening = { id, ref, result }
      const done = (): void => {
        if (opening?.result === result) opening = undefined
      }
      void result.then(done, done)
      return result
    },
  }
}

/** The file will not come. One that failed gets another try when it is opened. */
export function isLost(a: Attachment, asked: boolean): boolean {
  if (!a.state || a.state === 'queued' || a.state === 'on_demand') return false
  return a.state !== 'failed' || asked || !a.retry_ref
}

/** What shows after an update: the next one of the same person, or the first new one of who follows. */
export const nextUp = (
  group: StatusGroup,
  index: number,
  after?: StatusGroup,
): Message | undefined => group.items[index + 1] ?? after?.items[Math.max(0, after.firstNew)]
