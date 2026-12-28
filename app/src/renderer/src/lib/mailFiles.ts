import { localDb } from './localDb'

/**
 * The files and the formatting of mail that is being written. They are too large for localStorage,
 * where the text is, so they go in small databases of their own. Everything here is best effort.
 */
const FILES = localDb('atrium-mail', 'files')
const PAGES = localDb('atrium-mail-pages', 'pages')
type Place = typeof FILES

const put = (place: Place, id: string, value: unknown): Promise<unknown> =>
  place('readwrite', (s) => s.put(value, id))
const drop = (place: Place, id: string): Promise<unknown> => place('readwrite', (s) => s.delete(id))

/** What there is for these drafts. With `tidy` what belongs to a draft that is gone is removed. */
async function load(
  place: Place,
  draftIds: readonly string[],
  tidy: boolean,
): Promise<Map<string, unknown>> {
  const out = new Map<string, unknown>()
  const keys = (await place('readonly', (s) => s.getAllKeys())) ?? []
  for (const key of keys) {
    const id = String(key)
    if (!draftIds.includes(id)) {
      if (tidy) await drop(place, id)
    } else out.set(id, await place<unknown>('readonly', (s) => s.get(key)))
  }
  return out
}

export const saveMailFiles = (draftId: string, files: File[]): Promise<unknown> =>
  files.length > 0 ? put(FILES, draftId, files) : drop(FILES, draftId)

export async function loadMailFiles(
  draftIds: readonly string[],
  tidy = true,
): Promise<Map<string, File[]>> {
  const found = await load(FILES, draftIds, tidy)
  return new Map([...found].filter((e): e is [string, File[]] => Array.isArray(e[1])))
}

const waiting = new Map<string, string>()
let timer: ReturnType<typeof setTimeout> | undefined

function writePages(): void {
  timer = undefined
  for (const [id, html] of waiting) void put(PAGES, id, html)
  waiting.clear()
}

/** Writes at most a few times a second: a mail with pictures is large. */
export function saveMailPage(draftId: string, html: string): void {
  waiting.set(draftId, html)
  timer ??= setTimeout(writePages, 400)
}

export function dropMailPage(draftId: string): void {
  waiting.delete(draftId)
  void drop(PAGES, draftId)
}

export async function loadMailPages(
  draftIds: readonly string[],
  tidy = true,
): Promise<Map<string, string>> {
  const found = await load(PAGES, draftIds, tidy)
  return new Map([...found].filter((e): e is [string, string] => typeof e[1] === 'string'))
}

/** What is kept here now, for a browser that moves to another address (web/move.ts). */
export async function keptMail(): Promise<{ files: number; pages: Record<string, string> }> {
  const files = (await FILES('readonly', (s) => s.count())) ?? 0
  const pages: Record<string, string> = {}
  for (const key of (await PAGES('readonly', (s) => s.getAllKeys())) ?? []) {
    const html = await PAGES<unknown>('readonly', (s) => s.get(key))
    if (typeof html === 'string') pages[String(key)] = html
  }
  return { files, pages }
}

export async function putMailPages(pages: Record<string, string>): Promise<void> {
  await Promise.all(Object.entries(pages).map(([id, html]) => put(PAGES, id, html)))
}

/** For who signs out: nothing of a mail stays in the browser. */
export async function clearMailStore(): Promise<void> {
  clearTimeout(timer)
  timer = undefined
  waiting.clear()
  await Promise.all([FILES, PAGES].map((place) => place('readwrite', (s) => s.clear())))
}
