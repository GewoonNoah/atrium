import { ApiError } from '@/api/client'
import { getClient } from '@/api/session'
import {
  chatPictures,
  copyToSync,
  isPictureId,
  keepChatPicture,
  loadChatPictures,
  markRemoved,
  onChatPictures,
  removeChatPicture,
  removedPictures,
  type PictureId,
} from '@/lib/chatPictures'

/** The pictures that were in the account the last time: one that is gone was removed elsewhere. */
const KNOWN = 'atrium.sync.backgrounds'
const SETTLE = 300
const AGAIN = 30_000

function loadKnown(): Set<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(KNOWN) ?? '[]')
    return new Set(Array.isArray(ids) ? ids.filter(isPictureId) : [])
  } catch {
    return new Set()
  }
}

function saveKnown(ids: Iterable<string>): void {
  try {
    localStorage.setItem(KNOWN, JSON.stringify([...ids]))
  } catch {
    // Then one that was removed elsewhere goes back once. Nothing is lost.
  }
}

export interface PicturePlan {
  /** Removed here: take them out of the account. */
  remove: PictureId[]
  /** Removed on another device. */
  forget: PictureId[]
  send: PictureId[]
  fetch: PictureId[]
}

/**
 * What to do so that this device and the account have the same pictures. One that is only missing
 * here is fetched, never removed: a browser can empty its database by itself.
 */
export function planPictures(
  here: readonly PictureId[],
  there: readonly PictureId[],
  known: ReadonlySet<string>,
  removed: readonly PictureId[],
): PicturePlan {
  return {
    remove: there.filter((id) => removed.includes(id)),
    forget: here.filter((id) => !there.includes(id) && known.has(id)),
    send: here.filter((id) => !there.includes(id) && !known.has(id)),
    fetch: there.filter((id) => !here.includes(id) && !removed.includes(id)),
  }
}

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(text)
}

function toBlob(data: string): Blob {
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
  // The core lets nothing else in.
  return new Blob([bytes], { type: bytes[0] === 0xff ? 'image/jpeg' : 'image/webp' })
}

const idsHere = (): PictureId[] => chatPictures().map((p) => p.id)
const status = (error: unknown): number => (error instanceof ApiError ? error.status : 0)

/** Keeps your own chat backgrounds the same on all your devices. `look` when they may differ. */
export function startPictureBridge(): { look: () => void; stop: () => void } {
  let alive = true
  let running = false
  let again = false
  let timer: ReturnType<typeof setTimeout> | undefined
  /** What the last round knew to be here. Anything else is a change of the person. */
  let seen = new Set<string>()
  const changed = (): boolean => idsHere().join() !== [...seen].sort().join()
  /** These cannot go to or come from the account, so they are not tried every time. */
  const refused = new Set<string>()

  const round = async (): Promise<void> => {
    const client = getClient()
    // First what was known, or one that another window sends meanwhile looks removed elsewhere.
    const known = loadKnown()
    const there = (await client.syncBackgrounds()).filter(isPictureId)
    await loadChatPictures()
    const removed = removedPictures()
    const plan = planPictures(idsHere(), there, known, removed)
    seen = new Set(idsHere())
    for (const id of plan.remove) {
      await client.syncRemoveBackground(id)
      known.delete(id)
      saveKnown(known)
    }
    for (const id of removed) markRemoved(id, false)
    for (const id of plan.forget) {
      await removeChatPicture(id, true)
      seen.delete(id)
      known.delete(id)
    }
    for (const id of there) if (!plan.remove.includes(id)) known.add(id)
    saveKnown(known)
    for (const id of plan.fetch) {
      if (!alive) return
      if (refused.has(id)) continue
      try {
        const blob = toBlob((await client.syncBackground(id)).data)
        // Removed while it came in.
        if (removedPictures().includes(id)) continue
        await keepChatPicture({ id, blob, url: URL.createObjectURL(blob) })
        seen.add(id)
      } catch (error) {
        if (error instanceof ApiError && error.status !== 404) throw error
        refused.add(id) // it is gone again, or this browser keeps nothing
      }
    }
    for (const id of plan.send) {
      if (!alive) return
      const picture = chatPictures().find((p) => p.id === id)
      if (!picture || refused.has(id)) continue
      try {
        const copy = await copyToSync(picture.blob)
        await client.syncPutBackground(id, await toBase64(copy))
        known.add(id)
        saveKnown(known)
      } catch (error) {
        if (error instanceof ApiError && error.status !== 400) throw error
        refused.add(id)
      }
    }
  }

  const run = async (): Promise<void> => {
    if (running) {
      again = true
      return
    }
    running = true
    let wait: number | undefined
    try {
      again = false
      await round()
    } catch (error) {
      // An older Atrium, or one without sync, does not have them.
      if ([403, 404, 405].includes(status(error))) seen = new Set(idsHere())
      else wait = AGAIN
    }
    running = false
    if (again || (wait === undefined && changed())) wait = SETTLE
    if (wait !== undefined) look(wait)
  }

  function look(wait = SETTLE): void {
    if (!alive) return
    clearTimeout(timer)
    timer = setTimeout(() => void run(), wait)
  }

  const unlisten = onChatPictures(() => {
    if (!running && changed()) look()
  })

  return {
    look: () => look(),
    stop: () => {
      alive = false
      clearTimeout(timer)
      unlisten()
    },
  }
}
