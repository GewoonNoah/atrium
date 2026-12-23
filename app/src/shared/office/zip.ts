/** Reads a zip that is in memory, as Word and Excel files are. Knows nothing about the disk. */

const MAX_ENTRIES = 5000
/** The limit is what comes out, so a small file cannot unpack into gigabytes. */
export const MAX_FILE = 24 * 1024 * 1024

export type Zip = (name: string, limit?: number) => Uint8Array | null

interface Entry {
  method: number
  packed: Uint8Array
}

export const utf8 = (data: Uint8Array): string => new TextDecoder().decode(data)

export function base64(data: Uint8Array): string {
  let out = ''
  for (let at = 0; at < data.length; at += 0x8000)
    out += String.fromCharCode(...data.subarray(at, at + 0x8000))
  return btoa(out)
}

/** The files in a zip, still packed. */
export function entriesOf(data: Uint8Array): Map<string, Entry> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let end = data.length - 22
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1
  if (end < 0) throw new Error('not a zip')
  const count = Math.min(view.getUint16(end + 10, true), MAX_ENTRIES)
  const entries = new Map<string, Entry>()
  let at = view.getUint32(end + 16, true)
  for (let i = 0; i < count && at + 46 <= data.length; i += 1) {
    if (view.getUint32(at, true) !== 0x02014b50) break
    const nameLength = view.getUint16(at + 28, true)
    const name = utf8(data.subarray(at + 46, at + 46 + nameLength)).replace(/\\/g, '/')
    const size = view.getUint32(at + 20, true)
    const offset = view.getUint32(at + 42, true)
    if (offset + 30 <= data.length) {
      const start =
        offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true)
      entries.set(name, {
        method: view.getUint16(at + 10, true),
        packed: data.subarray(start, start + size),
      })
    }
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }
  return entries
}

/** `inflate` gives at most so many bytes, and throws when there are more. */
export function openZip(
  data: Uint8Array,
  inflate: (packed: Uint8Array, limit: number) => Uint8Array,
): Zip {
  const entries = entriesOf(data)
  return (name, limit = MAX_FILE) => {
    const entry = entries.get(name)
    if (!entry) return null
    if (entry.method === 0) return entry.packed.length > limit ? null : entry.packed
    return entry.method === 8 ? inflate(entry.packed, limit) : null
  }
}
