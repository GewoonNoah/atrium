/** The icon in the colours of the person: a PNG for each size, as the page drew them. */
export type IconPictures = Record<number, Buffer>

const SIZES = new Set([16, 24, 32, 48, 64, 128, 256, 512])
const PREFIX = 'data:image/png;base64,'
const SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex')
/** A drawing with a few colours is much smaller than this. */
const MAX_LENGTH = 1_000_000

function picture(value: unknown, size: number): Buffer | null {
  if (typeof value !== 'string' || value.length > MAX_LENGTH || !value.startsWith(PREFIX))
    return null
  const png = Buffer.from(value.slice(PREFIX.length), 'base64')
  if (png.length < 24 || !png.subarray(0, 8).equals(SIGNATURE)) return null
  return png.readUInt32BE(16) === size && png.readUInt32BE(20) === size ? png : null
}

/** What a page or the file of last time says; null when any of it is not a picture of its size. */
export function parsePictures(raw: unknown): IconPictures | null {
  if (typeof raw !== 'object' || raw === null) return null
  const out: IconPictures = {}
  for (const [name, value] of Object.entries(raw)) {
    const size = Number(name)
    const png = SIZES.has(size) ? picture(value, size) : null
    if (!png) return null
    out[size] = png
  }
  return Object.keys(out).length > 0 ? out : null
}

export const packPictures = (pictures: IconPictures): Record<string, string> =>
  Object.fromEntries(
    Object.entries(pictures).map(([size, png]) => [size, PREFIX + png.toString('base64')]),
  )

/** A Windows icon with these sizes in it, up to 256. As in scripts/make-icons.cjs. */
export function icoOf(pictures: IconPictures): Buffer {
  const images = Object.entries(pictures)
    .map(([size, png]) => ({ size: Number(size), png }))
    .filter(({ size }) => size <= 256)
  const header = Buffer.alloc(6 + images.length * 16)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(images.length, 4)
  let offset = header.length
  images.forEach(({ size, png }, i) => {
    const at = 6 + i * 16
    // 0 stands for 256.
    header.writeUInt8(size % 256, at)
    header.writeUInt8(size % 256, at + 1)
    header.writeUInt16LE(1, at + 4)
    header.writeUInt16LE(32, at + 6)
    header.writeUInt32LE(png.length, at + 8)
    header.writeUInt32LE(offset, at + 12)
    offset += png.length
  })
  return Buffer.concat([header, ...images.map(({ png }) => png)])
}
