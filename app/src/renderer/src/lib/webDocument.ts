import { dateLocale } from './i18n'
import { documentPage, kindOf } from '@shared/office/page'
import { entriesOf, MAX_FILE, type Zip } from '@shared/office/zip'

/** Shows a document in the browser version, with what the desktop app uses for it. */

const MAX_OFFICE = 60 * 1024 * 1024
/** Everything that comes out of one file together. */
const MAX_ALL = 160 * 1024 * 1024
/** What the pages are made of. Fonts, themes and sounds stay packed. */
const USED = /^(word|xl)\/([^/]+\.xml|_rels\/[^/]+|worksheets\/[^/]+\.xml|media\/[^/]+)$/

async function inflate(packed: Uint8Array, limit: number): Promise<Uint8Array | null> {
  const reader = new Blob([packed as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'))
    .getReader()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > limit) {
      await reader.cancel()
      return null
    }
    parts.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** A browser only unpacks in steps, so everything is unpacked before it is read. */
export async function unpack(data: Uint8Array): Promise<Zip> {
  const files = new Map<string, Uint8Array>()
  let left = MAX_ALL
  for (const [name, { method, packed }] of entriesOf(data)) {
    if (!USED.test(name) || (method !== 0 && method !== 8)) continue
    const file = method === 0 ? packed : await inflate(packed, left)
    if (!file) throw new Error('This file is too large to show here.')
    files.set(name, file)
    left -= file.length
    if (left < 0) throw new Error('This file is too large to show here.')
  }
  return (name, limit = MAX_FILE) => {
    const file = files.get(name)
    return !file || file.length > limit ? null : file
  }
}

export type WebDocument = { pdf: Blob } | { html: string }

export async function readDocument(blob: Blob, name: string): Promise<WebDocument> {
  const kind = kindOf(name)
  if (!kind) {
    // Only what is a PDF gets the reader of the browser. Anything else could be a page that runs.
    const head = new Uint8Array(await blob.slice(0, 1024).arrayBuffer())
    if (!new TextDecoder('latin1').decode(head).includes('%PDF-'))
      throw new Error('Atrium could not read this file.')
    return { pdf: new Blob([blob], { type: 'application/pdf' }) }
  }
  if (blob.size > MAX_OFFICE) throw new Error('This file is too large to show here.')
  const data = new Uint8Array(await blob.arrayBuffer())
  const zip = kind === 'word' || kind === 'sheet' ? await unpack(data) : null
  const html = documentPage(kind, data, name, dateLocale, () => zip!)
  // A link opens in a new tab. A sheet only has links to its own tabs.
  return { html: kind === 'word' ? html.replace('<title>', '<base target="_blank"><title>') : html }
}
