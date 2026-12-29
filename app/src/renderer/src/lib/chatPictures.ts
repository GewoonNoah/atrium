import { localDb } from './localDb'

/**
 * Your own pictures for behind a chat, kept in this browser or app. The settings only have the id of
 * the one that is on. A smaller copy goes to your other devices (features/sync/pictureBridge.ts).
 */
export type PictureId = `photo-${string}`

export interface ChatPicture {
  id: PictureId
  blob: Blob
  /** For as long as this window is open, so that an undo can use it again. */
  url: string
}

export const MAX_CHAT_PICTURES = 24
/** The longest side. Enough for a large screen. */
const MAX_SIDE = 2560
/** Of a copy for your other devices, which has to fit in one record (sync/backgrounds.go in the core). */
export const MAX_COPY_BYTES = 180 * 1024
/** The longest side and the quality to try, the best first. Few, as each takes a phone a moment. */
const COPIES = [
  [MAX_SIDE, 0.7],
  [1920, 0.75],
  [1920, 0.5],
  [1440, 0.6],
  [1440, 0.4],
  [960, 0.5],
  [960, 0.3],
] as const
/** The ones that you removed here, until your other devices know. */
const REMOVED = 'atrium.backgrounds.removed'

const run = localDb('atrium-backgrounds', 'pictures')

let pictures: readonly ChatPicture[] = []
const listeners = new Set<() => void>()

function show(next: ChatPicture[]): void {
  // The id starts with the time, so the oldest is first.
  pictures = next.sort((a, b) => (a.id < b.id ? -1 : 1))
  listeners.forEach((l) => l())
}

export const isPictureId = (value: unknown): value is PictureId =>
  typeof value === 'string' && /^photo-[a-z0-9]{6,20}$/.test(value)

export const chatPictures = (): readonly ChatPicture[] => pictures

export function onChatPictures(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const chatPictureUrl = (id: PictureId): string | undefined =>
  pictures.find((p) => p.id === id)?.url

export async function loadChatPictures(): Promise<void> {
  const stored = await run<{ id: unknown; blob: unknown }[]>('readonly', (s) => s.getAll())
  if (!stored) return
  show(
    stored.flatMap(({ id, blob }) => {
      if (!isPictureId(id) || !(blob instanceof Blob)) return []
      return [{ id, blob, url: chatPictureUrl(id) ?? URL.createObjectURL(blob) }]
    }),
  )
}

export function removedPictures(): PictureId[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(REMOVED) ?? '[]')
    return Array.isArray(ids) ? ids.filter(isPictureId) : []
  } catch {
    return []
  }
}

export function markRemoved(id: PictureId, removed: boolean): void {
  const others = removedPictures().filter((r) => r !== id)
  try {
    // Without an account nobody asks for them, so the list cannot go on forever.
    localStorage.setItem(REMOVED, JSON.stringify(removed ? [...others, id].slice(-100) : others))
  } catch {
    // Then the picture comes back from another device, and can be removed again.
  }
}

const read = (file: Blob): Promise<ImageBitmap> =>
  createImageBitmap(file).catch(() => {
    throw new Error('This picture could not be read')
  })

async function draw(
  bitmap: ImageBitmap,
  side: number,
  type: string,
  quality: number,
): Promise<Blob> {
  const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const context = canvas.getContext('2d')
  if (context && type === 'image/jpeg') {
    context.fillStyle = '#fff' // a JPEG has nothing see-through, and would make that black
    context.fillRect(0, 0, canvas.width, canvas.height)
  }
  context?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, type, quality))
  if (!blob) throw new Error('This picture could not be read')
  return blob
}

/** A copy that is no larger than needed, without the place and camera a photo can carry. */
async function shrink(file: Blob): Promise<Blob> {
  const bitmap = await read(file)
  try {
    return await draw(bitmap, MAX_SIDE, 'image/webp', 0.86)
  } finally {
    bitmap.close()
  }
}

/** The best copy that is small enough to go to your other devices. */
export async function copyToSync(picture: Blob): Promise<Blob> {
  if (picture.size <= MAX_COPY_BYTES && /^image\/(webp|jpeg)$/.test(picture.type)) return picture
  const bitmap = await read(picture)
  try {
    let type = 'image/webp'
    for (const [side, quality] of COPIES) {
      let blob = await draw(bitmap, side, type, quality)
      if (blob.type !== type) {
        type = 'image/jpeg' // Safari cannot make WebP, and gives a large PNG instead
        blob = await draw(bitmap, side, type, quality)
      }
      if (blob.size <= MAX_COPY_BYTES) return blob
    }
  } finally {
    bitmap.close()
  }
  throw new Error('This picture is too large')
}

/** Stores a picture, or puts one back that was removed. */
export async function keepChatPicture(picture: ChatPicture): Promise<void> {
  const { id, blob } = picture
  const stored = await run('readwrite', (s) => s.put({ id, blob }, id))
  if (stored === undefined) throw new Error('This picture could not be saved')
  markRemoved(id, false)
  show([...pictures.filter((p) => p.id !== id), picture])
}

export async function addChatPicture(file: Blob): Promise<PictureId> {
  if (pictures.length >= MAX_CHAT_PICTURES) throw new Error('Remove a picture first to add more')
  const blob = await shrink(file)
  const random = Math.random().toString(36).slice(2, 7)
  const id: PictureId = `photo-${Date.now().toString(36)}${random}`
  await keepChatPicture({ id, blob, url: URL.createObjectURL(blob) })
  return id
}

/** Removes a picture, on your other devices too unless it was removed there. */
export async function removeChatPicture(id: PictureId, there = false): Promise<void> {
  if (!there) markRemoved(id, true)
  await run('readwrite', (s) => s.delete(id))
  show(pictures.filter((p) => p.id !== id))
}

export async function clearChatPictures(): Promise<void> {
  await run('readwrite', (s) => s.clear())
}
