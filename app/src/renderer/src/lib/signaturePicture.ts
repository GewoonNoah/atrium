import type { MailPicture } from '@/api/mail'

/** What the core takes. The picture goes along with every mail, so it should stay small. */
const MAX_BYTES = 700_000
/** Twice as wide as it is shown at most, for sharp screens. */
const MAX_WIDTH = 1200
const WIDTH = 400
const KINDS = ['image/png', 'image/jpeg', 'image/gif']

export const PICTURE_WIDTHS = [150, 250, 400, 600]

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(new Error('This picture could not be read'))
    reader.readAsDataURL(blob)
  })
}

/** Reads a picture for a signature, and makes one that is too large smaller. */
export const readPicture = (file: File): Promise<MailPicture> =>
  read(file, MAX_WIDTH, MAX_BYTES, WIDTH)

/** The same for a picture between the text of a mail, which may be larger. */
export const readInline = (file: File): Promise<MailPicture> => read(file, 2000, 3_000_000, 600)

/** Makes the pictures in a signature ready for the core: a photo that was cropped is a large PNG. */
export async function fitPictures(html: string): Promise<string> {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  for (const img of doc.querySelectorAll('img')) {
    const [, type = '', data = ''] =
      /^data:(image\/[\w.+-]+);base64,(.+)$/s.exec(img.getAttribute('src') ?? '') ?? []
    if (!data || (KINDS.includes(type) && data.length * 0.75 <= MAX_BYTES)) continue
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
    const file = new File([bytes], img.alt, { type })
    const p = await read(file, MAX_WIDTH, MAX_BYTES, Infinity)
    img.setAttribute('src', `data:${p.type};base64,${p.data}`)
    if (!img.style.width && !img.hasAttribute('width')) img.style.width = `${p.width}px`
  }
  return doc.body.innerHTML
}

async function read(
  file: File,
  maxWidth: number,
  maxBytes: number,
  shown: number,
): Promise<MailPicture> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('Use a PNG, JPEG or GIF picture')
  })
  const { width, height } = bitmap
  let blob: Blob = file
  if (!KINDS.includes(file.type) || width > maxWidth || file.size > maxBytes) {
    const scale = Math.min(1, maxWidth / width)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(width * scale)
    canvas.height = Math.max(1, Math.round(height * scale))
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const as = (type: string): Promise<Blob | null> =>
      new Promise((resolve) => canvas.toBlob(resolve, type, 0.88))
    const png = await as('image/png')
    const small = png && png.size <= maxBytes ? png : await as('image/jpeg')
    if (!small || small.size > maxBytes) throw new Error('This picture is too large')
    blob = small
  }
  bitmap.close()
  // One of our own words, and not what the file says about itself: it becomes part of an address.
  const type = KINDS.find((kind) => kind === blob.type)
  if (!type) throw new Error('Use a PNG, JPEG or GIF picture')
  const name = file.name.replace(/\.[^.]+$/, '').slice(0, 60)
  return { name, type, width: Math.min(shown, width), data: await toBase64(blob) }
}
