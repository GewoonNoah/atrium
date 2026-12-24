/**
 * Makes sense of the lists that Outlook loads for its own page, see mailWebTap.ts. They say exactly
 * what the page shows in short, and also what is below the part that is in view. The page itself
 * always has the last word: a list only counts when the rows in view are in it, one after another.
 *
 * Pure, no electron imports. What comes in is from a page, so nothing about it is taken for granted.
 */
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
const MAX_ROWS = 10_000
/** The page can show a time without its day, or a day without its time. */
const NEAR_MS = 36 * 3600_000

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')
const same = (a: string, b: string): boolean => tidy(a).toLowerCase() === tidy(b).toLowerCase()

function parseData(raw: unknown): DataRow | null {
  if (!isObject(raw)) return null
  const key = text(raw.key, 2048)
  const last = isObject(raw.last) ? raw.last : {}
  const date = Date.parse(text(raw.date, 40))
  if (!key || !Number.isFinite(date)) return null
  const email = text(last.email, 320)
  return {
    key,
    names: (Array.isArray(raw.names) ? raw.names : []).map((n) => tidy(text(n, 300))),
    last: {
      name: tidy(text(last.name, 300)),
      email: /^[^\s<>;,]+@[^\s<>;,]+$/.test(email) ? email : '',
    },
    subject: tidy(text(raw.subject, 1000)),
    snippet: tidy(text(raw.snippet, 1000)).slice(0, 500),
    date,
    unread: Number(raw.unread) > 0,
    files: raw.files === true,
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
    // What is read or not changes in the page first.
    return { ...row, from, date: data.date, files: data.files }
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
      })),
    }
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
  mark(key: string, unread: boolean): void {
    for (const list of this.lists)
      for (const row of list.rows) if (row.key === key) row.unread = unread
  }

  clear(): void {
    this.lists = []
    this.rows.clear()
  }
}
