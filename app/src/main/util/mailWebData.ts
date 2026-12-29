/**
 * Makes sense of the lists that Outlook loads for its own page, see mailWebTap.ts. They say exactly
 * what the page shows in short, and also what is below the part that is in view. The page itself
 * always has the last word: a list only counts when the rows in view are in it, one after another.
 *
 * Pure, no electron imports. What comes in is from a page, so nothing about it is taken for granted.
 */
import type { MailWebPart, MailWebPhoto, MailWebWhole } from '../../shared/ipc'
import { tidy, type MailRow } from './mailWebRead'

interface Person {
  name: string
  email: string
}

export interface DataRow {
  key: string
  /** Everybody who wrote in the conversation. */
  names: string[]
  last: Person
  subject: string
  snippet: string
  date: number
  unread: boolean
  files: boolean
  starred?: boolean
}

interface Packet {
  folder: string
  start: number
  total: number
  at: number
  rows: DataRow[]
}

/** The top of one list, as far as it was loaded, without gaps. */
interface List {
  folder: string
  total: number
  at: number
  rows: DataRow[]
}

const MAX_LISTS = 16
const MAX_PHOTOS = 100
/** 150 kB as base64. */
const MAX_PHOTO = 200_000
const MAX_ROWS = 10_000
/** The page can show a time without its day, or a day without its time. */
const NEAR_MS = 36 * 3600_000

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')
const same = (a: string, b: string): boolean => tidy(a).toLowerCase() === tidy(b).toLowerCase()

export function parsePerson(raw: unknown): Person {
  const { name, email } = isObject(raw) ? raw : {}
  const address = text(email, 320)
  return {
    name: tidy(text(name, 300)),
    email: /^[^\s<>;,]+@[^\s<>;,]+$/.test(address) ? address : '',
  }
}

function parseData(raw: unknown): DataRow | null {
  if (!isObject(raw)) return null
  const key = text(raw.key, 2048)
  const date = Date.parse(text(raw.date, 40))
  if (!key || !Number.isFinite(date)) return null
  return {
    key,
    names: (Array.isArray(raw.names) ? raw.names : []).map((n) => tidy(text(n, 300))),
    last: parsePerson(raw.last),
    subject: tidy(text(raw.subject, 1000)),
    snippet: tidy(text(raw.snippet, 1000)).slice(0, 500),
    date,
    unread: Number(raw.unread) > 0,
    files: raw.files === true,
    ...(typeof raw.starred === 'boolean' && { starred: raw.starred }),
  }
}

/** null when it is not a list, or when a row in it makes no sense: then its places are not right. */
function parsePacket(raw: unknown): Packet | null {
  if (!isObject(raw) || !Array.isArray(raw.rows) || raw.rows.length > 1000) return null
  const { folder, end, total, at } = raw
  if (typeof folder !== 'string' || !folder) return null
  if (!Number.isInteger(end) || !Number.isInteger(total) || typeof at !== 'number') return null
  const rows = raw.rows.map(parseData)
  if (rows.some((row) => !row)) return null
  const start = (end as number) - rows.length
  if (start < 0 || (total as number) < rows.length) return null
  return { folder, start, total: total as number, at, rows: rows as DataRow[] }
}

/** Who a row is from: the last one, unless that is the person and the page shows the others. */
function senderOf({ names, last }: DataRow): string {
  const name = names.find((n) => same(n, last.name)) ?? names[0] ?? last.name
  if (!last.email || !same(name, last.name)) return name
  return same(name, last.email) || !name ? last.email : `${name} <${last.email}>`
}

const bareName = (from: string): string => from.replace(/\s*<[^<>]*>$/, '')

/** Whether the page shows who wrote. In the folder with sent mail it shows who got it. */
const showsSender = (row: MailRow, data: DataRow): boolean => {
  const shown = tidy(bareName(row.from)).toLowerCase()
  return [...data.names, data.last.name, data.last.email].some(
    (name) => !!name && shown.includes(name.toLowerCase()),
  )
}

/** The same mail as in the page: a conversation gets new ones, and then the data is of before. */
function isCurrent(row: MailRow, data: DataRow): boolean {
  if (row.date && Math.abs(row.date - data.date) > NEAR_MS) return false
  return !row.snippet || !data.snippet || row.snippet.includes(data.snippet.slice(0, 24))
}

const pad = (n: number): string => String(n).padStart(2, '0')
function dateText(date: number): string {
  const d = new Date(date)
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export class MailData {
  private lists: List[] = []
  private readonly rows = new Map<string, DataRow>()

  /** Takes over what came in since the last time, the oldest first. */
  take(packets: unknown): void {
    if (!Array.isArray(packets)) return
    for (const raw of packets) {
      const packet = parsePacket(raw)
      if (!packet) continue
      for (const row of packet.rows) {
        this.rows.delete(row.key)
        this.rows.set(row.key, row)
      }
      if (packet.start === 0) this.top(packet)
      else this.more(packet)
    }
    for (const key of this.rows.keys()) {
      if (this.rows.size <= MAX_ROWS) break
      this.rows.delete(key)
    }
  }

  private top({ folder, total, at, rows }: Packet): void {
    // The two parts of an inbox are lists of the same folder with other mail in them.
    const keys = new Set(rows.map((row) => row.key))
    const old = this.lists.find(
      (list) =>
        list.folder === folder &&
        (rows.length === 0
          ? list.rows.length === 0
          : list.rows.slice(0, rows.length).filter((row) => keys.has(row.key)).length * 2 >
            Math.min(rows.length, list.rows.length)),
    )
    const unchanged = old?.total === total && rows.every((row, i) => old.rows[i]?.key === row.key)
    const next = {
      folder,
      total,
      at,
      rows: [...rows, ...(unchanged ? old.rows.slice(rows.length) : [])],
    }
    this.lists = [...this.lists.filter((list) => list !== old), next].slice(-MAX_LISTS)
  }

  /** Each next part starts with the last row of the one before. */
  private more({ folder, start, total, rows }: Packet): void {
    const list = this.lists.findLast(
      (l) =>
        l.folder === folder &&
        (l.rows.length > start ? l.rows[start]?.key === rows[0]?.key : l.rows.length === start),
    )
    if (!list || list.rows.length + rows.length > MAX_ROWS) return
    list.rows = [...list.rows.slice(0, start), ...rows, ...list.rows.slice(start + rows.length)]
    list.total = total
  }

  /** A row of the page with what the data knows better. */
  exact(row: MailRow): MailRow {
    const data = this.rows.get(row.key)
    if (!data || !isCurrent(row, data)) return row
    const from = showsSender(row, data) ? senderOf(data) : row.from
    // What is read or has a flag changes in the page first.
    const starred = row.starred ?? data.starred
    return {
      ...{ ...row, from, date: data.date, files: data.files },
      ...(starred !== undefined && { starred }),
    }
  }

  /**
   * The list of which the page shows these rows, when that was loaded after `since`. It can be
   * longer than what is in view, and shorter than its total while the page has not loaded the rest.
   */
  listOf(shown: MailRow[], since: number): { rows: MailRow[]; total: number } | null {
    if (shown.length === 0) return null
    const list = this.lists.findLast((l) => {
      if (l.at < since) return false
      const places = new Map(l.rows.map((row, i) => [row.key, i]))
      const at = shown.map((row) => places.get(row.key) ?? NaN)
      return Math.max(...at) - Math.min(...at) === shown.length - 1
    })
    if (!list) return null
    // Other names than the ones who wrote: then the rest of the list would be wrong as well.
    const named = shown.filter((row) => {
      const data = this.rows.get(row.key)
      return !!data && showsSender(row, data)
    })
    if (named.length * 2 < shown.length) return null
    return {
      total: list.total,
      rows: list.rows.map((data) => ({
        key: data.key,
        from: senderOf(data),
        subject: data.subject,
        snippet: data.snippet,
        date_text: dateText(data.date),
        date: data.date,
        unread: data.unread,
        files: data.files,
        ...(data.starred !== undefined && { starred: data.starred }),
      })),
    }
  }

  /** Outlook hands its mail to this page in a way that Atrium can see. */
  get works(): boolean {
    return this.rows.size > 0
  }

  /** When the newest mail of a conversation came, as far as a list said so. */
  dateOf(key: string): number {
    return this.rows.get(key)?.date ?? 0
  }

  /** Atrium moved it away: the page can take a while to load its list again. */
  forget(key: string): void {
    for (const list of this.lists) {
      const left = list.rows.filter((row) => row.key !== key)
      list.total -= list.rows.length - left.length
      list.rows = left
    }
    this.rows.delete(key)
  }

  /** Atrium marked it. */
  mark(key: string, change: Partial<Pick<DataRow, 'unread' | 'starred'>>): void {
    for (const row of [...this.lists.flatMap((list) => list.rows), this.rows.get(key)])
      if (row?.key === key) Object.assign(row, change)
  }

  clear(): void {
    this.lists = []
    this.rows.clear()
  }
}

/** A conversation as Outlook loaded it. */
export interface Talk {
  /** When it came. */
  at: number
  parts: MailWebPart[]
}

const MAX_PARTS = 500
const MAX_HTML = 6_000_000
/** What one answer holds: a conversation with more than this loses the text of its oldest mails. */
export const MAX_WHOLE = 16_000_000

const people = (raw: unknown): Person[] =>
  (Array.isArray(raw) ? raw.slice(0, 200) : []).map(parsePerson).filter((p) => p.name || p.email)

/** A picture in the text is a file too: the text then names it as `cid:<name>@…`. */
function parseFiles(raw: unknown, html: string): MailWebPart['files'] {
  const lower = html.toLowerCase()
  const out: MailWebPart['files'] = []
  for (const file of Array.isArray(raw) ? raw.slice(0, 100) : []) {
    if (!isObject(file)) continue
    const name = tidy(text(file.name, 300))
    if (!name || lower.includes(`cid:${name.toLowerCase()}`)) continue
    const size = Number(file.size)
    out.push({
      ...{ name, type: text(file.type, 200) },
      size: Number.isFinite(size) && size > 0 ? Math.round(size) : 0,
    })
  }
  return out
}

function parsePart(raw: unknown): MailWebPart | null {
  if (!isObject(raw)) return null
  const id = text(raw.id, 1000)
  if (!id) return null
  const html = typeof raw.html === 'string' && raw.html.length <= MAX_HTML ? raw.html : ''
  const snippet = tidy(text(raw.snippet, 1000)).slice(0, 500)
  const date = Date.parse(text(raw.date, 40))
  return {
    ...{ id, from: parsePerson(raw.from), to: people(raw.to), cc: people(raw.cc) },
    date: Number.isFinite(date) ? date : 0,
    subject: tidy(text(raw.subject, 1000)),
    ...{ snippet, html, text: html ? '' : snippet },
    draft: raw.draft === true,
    unread: raw.unread === true,
    files: raw.attached === false ? [] : parseFiles(raw.files, html),
  }
}

/** The mails of a conversation, the oldest first. null when it makes no sense. */
export function parseTalk(raw: unknown): Talk | null {
  if (!isObject(raw) || typeof raw.at !== 'number' || !Array.isArray(raw.items)) return null
  const parts = raw.items.slice(-MAX_PARTS).map(parsePart)
  if (parts.length === 0 || parts.some((part) => !part)) return null
  const sorted = (parts as MailWebPart[]).sort((a, b) => a.date - b.date)
  return { at: raw.at, parts: sorted }
}

/** Photos of people. Whether it is a picture is up to the core, which makes it anew. */
export function parsePhotos(raw: unknown): MailWebPhoto[] {
  const out: MailWebPhoto[] = []
  for (const one of Array.isArray(raw) ? raw.slice(0, MAX_PHOTOS) : []) {
    const { email } = parsePerson(one)
    const data = isObject(one) ? one.data : undefined
    if (!email || typeof data !== 'string' || data.length > MAX_PHOTO) continue
    if (data && !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) continue
    out.push({ email: email.toLowerCase(), data })
  }
  return out
}

/** Whether the text of the newest mail is there, and nothing newer than `date` is missing. */
export function isWhole({ parts }: Talk, date: number): boolean {
  // The page can show a time without its seconds.
  const newest = parts.filter((part) => !part.draft).at(-1) ?? parts.at(-1)
  return !!newest?.html && (parts.at(-1)?.date ?? 0) >= date - 60_000
}

/** One answer of at most `max` bytes: the oldest mails keep only their first words. */
export function wholeOf(subject: string, parts: MailWebPart[], max = MAX_WHOLE): MailWebWhole {
  const sizeOf = (part: MailWebPart): number =>
    Buffer.byteLength(part.html) + Buffer.byteLength(part.text)
  let size = parts.reduce((sum, part) => sum + sizeOf(part), 0)
  const fitting = parts.map((part) => {
    if (size <= max) return part
    const short = { ...part, html: '', text: part.snippet }
    size -= sizeOf(part) - sizeOf(short)
    return short
  })
  return { subject: subject || (parts.find((part) => part.subject)?.subject ?? ''), parts: fitting }
}
