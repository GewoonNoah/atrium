/** Checks what the window asks for a web mailbox. Pure, no electron imports. */
import type {
  MailWebBounds,
  MailWebBox,
  MailWebJob,
  MailWebNode,
  MailWebSettings,
} from '../../shared/ipc'
import { isPlace, onProvider } from './mailWebUrls'

const MAX_BOXES = 100
const MAX_RECIPIENTS = 100
const MAX_TEXT = 1_000_000
/** As many mails as one job changes. The core cuts more in pieces. */
const MAX_KEYS = 25
const PROVIDERS: readonly string[] = ['outlook', 'outlook-live', 'gmail-web', 'owa']
const ACTIONS: readonly string[] = [
  'list',
  'search',
  'folders',
  'recent',
  'warm',
  'read',
  'send',
  'draft',
  'archive',
  'trash',
  'unread',
  'seen',
  'star',
  'unstar',
  'move',
  'pictures',
  'file',
]
/** These are about one mail, so never about several. */
const ONE: readonly string[] = ['read', 'pictures', 'file']

type Fields = Record<string, unknown>
type Address = { name?: string; email: string }

const isObject = (value: unknown): value is Fields =>
  !!value && typeof value === 'object' && !Array.isArray(value)

const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max

/** The id ends up in the name of a folder on disk, so nothing else than this. */
export const isMailId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value)

function parseBox(value: unknown): MailWebBox | null {
  if (!isObject(value) || !isMailId(value.id) || !isMailId(value.session)) return null
  if (!isText(value.name, 200) || !isText(value.url, 2048)) return null
  if (!PROVIDERS.includes(value.provider as string)) return null
  const provider = value.provider as MailWebBox['provider']
  const box: MailWebBox = {
    ...{ id: value.id, name: value.name, provider, url: value.url, session: value.session },
  }
  if (value.account) {
    if (!isText(value.account, 320)) return null
    box.account = value.account
  }
  return onProvider(box, box.url) ? box : null
}

export function parseBoxes(value: unknown): MailWebBox[] | null {
  if (!Array.isArray(value) || value.length > MAX_BOXES) return null
  const boxes = value.map(parseBox)
  if (boxes.some((box) => !box)) return null
  const list = boxes as MailWebBox[]
  return new Set(list.map((box) => box.id)).size === list.length ? list : null
}

export function parseMailSettings(value: unknown): MailWebSettings | null {
  if (!isObject(value)) return null
  const { awake, checkMinutes } = value
  if (!Number.isInteger(awake) || (awake as number) < 0 || (awake as number) > 10) return null
  if (typeof checkMinutes !== 'number' || !(checkMinutes >= 0 && checkMinutes <= 1440)) return null
  return { awake: awake as number, checkMinutes }
}

export function parseMailBounds(value: unknown): MailWebBounds | null {
  if (!isObject(value)) return null
  const { x, y, width, height } = value
  const numbers = [x, y, width, height]
  if (!numbers.every((n) => typeof n === 'number' && Math.abs(n) <= 100_000)) return null
  if ((width as number) < 0 || (height as number) < 0) return null
  return { x, y, width, height } as MailWebBounds
}

function parseAddresses(value: unknown): Address[] | null {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > MAX_RECIPIENTS) return null
  const out: Address[] = []
  for (const item of value as unknown[]) {
    if (!isObject(item) || !isText(item.email, 254)) return null
    // Goes into an address and a recipient field: one plain address, never a list.
    if (!/^[^\s@<>,;"'()]+@[^\s@<>,;"'()]+$/.test(item.email)) return null
    if (item.name !== undefined && !isText(item.name, 500)) return null
    out.push({ email: item.email, ...(item.name ? { name: item.name } : {}) })
  }
  return out
}

function parseMail(value: unknown): MailWebJob['mail'] | null {
  if (!isObject(value)) return null
  const to = parseAddresses(value.to)
  const cc = parseAddresses(value.cc)
  const bcc = parseAddresses(value.bcc)
  if (!to || !cc || !bcc) return null
  if (!isText(value.subject, 1000) || /[\r\n]/.test(value.subject)) return null
  if (!isText(value.text, MAX_TEXT)) return null
  const files = parseFiles(value.files)
  if (!files) return null
  // The page cannot take these from here, and leaving them out in silence would be worse.
  if (value.reply_to_id || value.forward_id) return null
  const mail = { to, cc, bcc, subject: value.subject, text: value.text }
  return files.length > 0 ? { ...mail, files } : mail
}

const MAX_FILES = 10
/** 25 MB as base64. */
const MAX_FILES_TEXT = 35_000_000

function parseFiles(value: unknown): NonNullable<NonNullable<MailWebJob['mail']>['files']> | null {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > MAX_FILES) return null
  const out: NonNullable<NonNullable<MailWebJob['mail']>['files']> = []
  let size = 0
  for (const file of value as unknown[]) {
    if (!isObject(file) || !isText(file.name, 300) || !file.name.trim()) return null
    if (/[\p{Cc}/\\]/u.test(file.name) || !isText(file.type, 200)) return null
    if (!isText(file.data, MAX_FILES_TEXT) || !/^[A-Za-z0-9+/]+={0,2}$/.test(file.data)) return null
    if ((size += file.data.length) > MAX_FILES_TEXT) return null
    out.push({ name: file.name, type: file.type, data: file.data })
  }
  return out
}

/** Only what every mail program shows, as base64: it becomes a file in the page. */
function parsePicture(value: unknown): MailWebJob['picture'] | null {
  if (!isObject(value) || !isText(value.name, 60) || !value.name) return null
  if (!/^image\/(png|jpeg|gif)$/.test(String(value.type))) return null
  const { width } = value
  if (!Number.isInteger(width) || (width as number) < 1 || (width as number) > 800) return null
  if (!isText(value.data, 1_000_000) || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.data)) return null
  return {
    ...{ name: value.name, type: value.type as string, width: width as number, data: value.data },
  }
}

const LINK = /^(https?:\/\/|mailto:)/i
const ATTRIBUTE =
  /^(style|href|width|height|align|valign|cellpadding|cellspacing|border|bgcolor|color|face|size|dir|colspan|rowspan|nowrap)$/
/** What can run or load something never comes in the page. */
const NOT_AN_ELEMENT =
  /^(script|style|iframe|frame|object|embed|link|meta|base|img|svg|math|form|input|button|textarea|select|template|audio|video|source)$/

/** The page gets it as elements, so only names and attributes that do nothing but show. */
function parseNodes(value: unknown, depth = 0): MailWebNode[] | null {
  if (!Array.isArray(value) || depth > 120) return null
  const out: MailWebNode[] = []
  for (const item of value as unknown[]) {
    if (isText(item, 20_000)) {
      out.push(item)
      continue
    }
    if (!Array.isArray(item)) return null
    const [name, attributes, ...inside] = item as unknown[]
    if (!isText(name, 20) || !/^[a-z][a-z0-9]*$/.test(name) || NOT_AN_ELEMENT.test(name))
      return null
    if (!isObject(attributes)) return null
    for (const [key, text] of Object.entries(attributes)) {
      if (!ATTRIBUTE.test(key) || !isText(text, 5000)) return null
      if (key === 'href' && !LINK.test(text) && !text.startsWith('#')) return null
      // An escape can spell url( in a way that only a browser reads. The core takes them out.
      if (key === 'style' && /url\s*\(|image-set|expression|@import|\\/i.test(text)) return null
    }
    const nodes = parseNodes(inside, depth + 1)
    if (!nodes) return null
    out.push([name, attributes as Record<string, string>, ...nodes])
  }
  return out
}

function parsePictures(value: unknown): NonNullable<MailWebJob['pictures']> | null {
  if (!Array.isArray(value) || value.length > 20) return null
  const out: NonNullable<MailWebJob['pictures']> = []
  for (const item of value as unknown[]) {
    const picture = parsePicture(item)
    const link = isObject(item) ? item.link : undefined
    if (!picture || (link && (!isText(link, 2000) || !LINK.test(link)))) return null
    out.push({ ...picture, ...(link ? { link: link as string } : {}) })
  }
  return out
}

function parseNear(value: unknown): MailWebJob['near'] | null {
  if (!isObject(value)) return null
  const near: NonNullable<MailWebJob['near']> = {}
  for (const name of ['text', 'subject', 'path'] as const) {
    if (!value[name]) continue
    if (!isText(value[name], 500)) return null
    near[name] = value[name].trim()
  }
  if (value.folder) {
    if (!isPlace(value.folder)) return null
    near.folder = value.folder
  }
  if (value.tab) {
    if (value.tab !== 'focused' && value.tab !== 'other') return null
    near.tab = value.tab
  }
  return near
}

const isKey = (value: unknown): value is string => isText(value, 2048) && !!value

function parseKeys(value: unknown): MailWebJob['keys'] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_KEYS) return null
  const out: NonNullable<MailWebJob['keys']> = []
  for (const item of value as unknown[]) {
    if (!isObject(item) || !isKey(item.key)) return null
    const near = item.near ? parseNear(item.near) : undefined
    if (near === null) return null
    // Twice the same one would fail the second time, when it is gone already.
    if (out.some(({ key }) => key === item.key)) continue
    out.push({ key: item.key, ...(near && { near }) })
  }
  return out
}

export function parseJob(value: unknown): MailWebJob | null {
  if (!isObject(value) || !isText(value.id, 100) || !value.id || !isMailId(value.mailbox_id)) {
    return null
  }
  if (!ACTIONS.includes(value.action as string)) return null
  const action = value.action as MailWebJob['action']
  const job: MailWebJob = { id: value.id, mailbox_id: value.mailbox_id, action }
  if (value.near) {
    const near = parseNear(value.near)
    if (!near) return null
    job.near = near
  }
  if (value.quiet === true && (action === 'folders' || action === 'list')) job.quiet = true
  if (action === 'folders' || action === 'recent' || action === 'warm') return job
  if (action === 'send' || action === 'draft') {
    if (value.signature) {
      if (!isText(value.signature, 5000)) return null
      job.signature = value.signature.trim()
      if (value.picture) {
        const picture = parsePicture(value.picture)
        if (!picture) return null
        job.picture = picture
      }
      if (value.formatted) {
        const formatted = parseNodes(value.formatted)
        const pictures = parsePictures(value.pictures ?? [])
        if (!formatted || !pictures) return null
        Object.assign(job, { formatted, pictures })
      }
    }
    const mail = parseMail(value.mail)
    if (!mail) return null
    const people = mail.to.length + mail.cc.length + mail.bcc.length
    if (value.body) {
      const body = parseNodes(value.body)
      const pictures = parsePictures(value.body_pictures ?? [])
      if (!body || !pictures) return null
      Object.assign(job, { body, body_pictures: pictures })
      if (value.own_sign === true) {
        // Without its formatting there is nothing to put in the place of the one of the page.
        if (job.signature && !job.formatted) return null
        Object.assign(job, { own_sign: true, keep_sign: value.keep_sign === true })
      }
    }
    if (value.key && value.forward === true) {
      const names = (value.with ?? []) as unknown[]
      if (!Array.isArray(names) || names.length > 100) return null
      if (!names.every((name) => isText(name, 300) && !!name)) return null
      if (mail.subject || people > MAX_RECIPIENTS || (action === 'send' && people === 0))
        return null
      if (!isKey(value.key)) return null
      return { ...job, mail, key: value.key, forward: true, with: names as string[] }
    }
    if (value.key) {
      // The page says who gets an answer and what it is about. To send one, the people have to be told
      // too: it only goes out when the page has the same ones.
      if (mail.subject || !mail.text.trim() || people > MAX_RECIPIENTS) return null
      if (action === 'send' ? people === 0 : people > 0) return null
      if (!isText(value.key, 2048)) return null
      return { ...job, mail, key: value.key, reply_all: value.reply_all === true }
    }
    if (people > MAX_RECIPIENTS || (action === 'send' && people === 0)) return null
    return { ...job, mail }
  }
  if (action === 'list' || action === 'search') {
    const limit = value.limit ?? 25
    if (!Number.isInteger(limit) || (limit as number) < 1) return null
    job.limit = Math.min(limit as number, job.quiet ? 5000 : 100)
    if (value.folder) {
      if (!isPlace(value.folder)) return null
      job.folder = value.folder
    }
    if (value.path) {
      if (!isText(value.path, 1000)) return null
      job.path = value.path.trim()
      if (action === 'list' && job.path && !job.quiet && value.check === true) job.check = true
    }
    if (action === 'list') return job
    if (!isText(value.text, 500) || !value.text.trim()) return null
    return { ...job, text: value.text.trim() }
  }
  if (action === 'move') {
    if (value.to) {
      if (!isText(value.to, 1000) || !value.to.trim()) return null
      job.to = value.to.trim()
    } else if (value.folder === 'inbox' || value.folder === 'junk') job.folder = value.folder
    else return null
  }
  if (action === 'file') {
    if (!isText(value.name, 300) || !value.name.trim()) return null
    job.name = value.name.trim()
  }
  if (action === 'pictures' && value.cids !== undefined) {
    const ids = value.cids
    if (
      !Array.isArray(ids) ||
      ids.length > 100 ||
      !ids.every((id) => isText(id, 1000) && id.trim())
    )
      return null
    job.cids = ids
  }
  if (value.keys) {
    // One or the other, and reading goes one by one.
    const keys = ONE.includes(action) || value.key ? null : parseKeys(value.keys)
    return keys ? { ...job, keys } : null
  }
  if (!isKey(value.key)) return null
  return {
    ...job,
    key: value.key,
    ...(action === 'read' && value.whole === true && { whole: true }),
  }
}
