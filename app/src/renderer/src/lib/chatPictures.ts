import { localDb } from './localDb'

/**
 * Your own pictures for behind a chat. They stay in this browser or app: the settings, which may
 * go to your other computers, only have the id of the one that is on.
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

/** A copy that is no larger than needed, without the place and camera a photo can carry. */
async function shrink(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('This picture could not be read')
  })
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/webp', 0.86))
  if (!blob) throw new Error('This picture could not be read')
  return blob
}

/** Stores a picture, or puts one back that was removed. */
export async function keepChatPicture(picture: ChatPicture): Promise<void> {
  const { id, blob } = picture
  const stored = await run('readwrite', (s) => s.put({ id, blob }, id))
  if (stored === undefined) throw new Error('This picture could not be saved')
  show([...pictures.filter((p) => p.id !== id), picture])
}

export async function addChatPicture(file: File): Promise<PictureId> {
  if (pictures.length >= MAX_CHAT_PICTURES) throw new Error('Remove a picture first to add more')
  const blob = await shrink(file)
  const random = Math.random().toString(36).slice(2, 7)
  const id: PictureId = `photo-${Date.now().toString(36)}${random}`
  await keepChatPicture({ id, blob, url: URL.createObjectURL(blob) })
  return id
}

export async function removeChatPicture(id: PictureId): Promise<void> {
  await run('readwrite', (s) => s.delete(id))
  show(pictures.filter((p) => p.id !== id))
}

export async function clearChatPictures(): Promise<void> {
  await run('readwrite', (s) => s.clear())
}
