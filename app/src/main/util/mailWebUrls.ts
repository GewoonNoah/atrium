/** Addresses of web mailboxes: where a page may go and how to open things. Pure, no electron. */
import type { MailWebBounds, MailWebBox, MailWebJob, MailWebPlace } from '../../shared/ipc'
import { hostWithin } from './loginScope'

/** Microsoft moves mailboxes between these; the page redirects by itself. */
const OUTLOOK = [
  'outlook.office.com',
  'outlook.office365.com',
  'outlook.cloud.microsoft',
  'outlook.live.com',
]
const GMAIL = ['mail.google.com']

/** Where the page itself opens attachments. */
const FILES = ['attachments.office.net', 'mail-attachment.googleusercontent.com']

const SIGN_IN = [
  'login.microsoftonline.com',
  'login.microsoft.com',
  'login.live.com',
  'login.windows.net',
  'account.live.com',
  'account.microsoft.com',
  'mysignins.microsoft.com',
  'accounts.google.com',
]

/** A body that makes the address longer than this is typed into the page instead. */
const MAX_BODY_IN_URL = 1500

type Mail = NonNullable<MailWebJob['mail']>
type Box = Pick<MailWebBox, 'provider' | 'url'>

function parse(url: string): URL | null {
  try {
    return new URL(url)
  } catch {
    return null
  }
}

export const mailPartition = (sessionId: string): string => `persist:mail-${sessionId}`

/** The folder in Partitions of a session, as Electron names it. */
export const partitionFolder = (sessionId: string): string => `mail-${sessionId.toLowerCase()}`

export const isHttps = (url: string): boolean => parse(url)?.protocol === 'https:'

/** Whether an address is the mail of this mailbox, not a sign-in or some other page. */
export function onProvider(box: Box, url: string): boolean {
  const page = parse(url)
  if (!page || page.protocol !== 'https:' || page.username || page.password) return false
  if (box.provider === 'owa') return page.host === parse(box.url)?.host
  return (box.provider === 'gmail-web' ? GMAIL : OUTLOOK).includes(page.hostname)
}

/**
 * What to do with a window the page wants to open. Pages of the provider and sign-in pages need
 * the session of the mailbox; a link in a mail belongs in the browser of the person.
 */
export function popupTarget(box: Box, url: string, opener: string): 'window' | 'browser' | 'deny' {
  if (!url || url === 'about:blank') return 'window'
  const target = parse(url)
  if (!target) return 'deny'
  if (target.protocol === 'https:') {
    if (onProvider(box, url)) return 'window'
    if ([...SIGN_IN, ...FILES].some((host) => hostWithin(target.hostname, host))) return 'window'
    // An organisation signs in on its own page, which may open a second step.
    if (!onProvider(box, opener) && parse(opener)?.host === target.host) return 'window'
  }
  return ['https:', 'http:', 'mailto:'].includes(target.protocol) ? 'browser' : 'deny'
}

/** Someone without a sign-in gets an advertisement at the normal address; this one asks to sign in. */
export function signInUrl(box: Box): string | null {
  if (box.provider === 'outlook-live') return 'https://outlook.live.com/owa/?nlp=1'
  if (box.provider === 'gmail-web') {
    return `https://accounts.google.com/ServiceLogin?service=mail&continue=${encodeURIComponent(box.url)}`
  }
  return null
}

/**
 * Steps of a Microsoft sign-in only take a form. Asked for in another way they are a page with this
 * error, and nothing on it goes on.
 */
export const isDeadSignIn = (url: string, text: string): boolean =>
  /^login\.(microsoftonline|microsoft)\.com$/.test(parse(url)?.hostname ?? '') &&
  text.includes('AADSTS900561')

/** A page of the provider that is neither the mail nor a sign-in. */
export function isAdvertisement(url: string): boolean {
  const host = parse(url)?.hostname ?? ''
  if (SIGN_IN.some((known) => hostWithin(host, known))) return false
  return hostWithin(host, 'microsoft.com') || hostWithin(host, 'google.com')
}

/** The address of a shared mailbox is in its path: /mail/info@example.com/. */
export function sharedAddress(box: Box): string | null {
  const segment = parse(box.url)
    ?.pathname.split('/')
    .find((part) => /@|%40/i.test(part))
  return segment ? decodeURIComponent(segment).toLowerCase() : null
}

/** The start of every address of this mailbox, on the host where the page is now. */
function base(box: Box, current: string): URL {
  const url = new URL(box.url)
  const now = parse(current)
  if (now && onProvider(box, current)) {
    url.host = now.host
    const account = /^\/mail\/u\/\d+\//.exec(now.pathname)
    if (box.provider === 'gmail-web' && account) url.pathname = account[0]
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  url.search = ''
  url.hash = ''
  return url
}

/** Gmail has no folder with what was archived, but it can search for that. */
const FOLDERS: Record<MailWebPlace, { outlook: string; gmail: string; gmailWord: string }> = {
  inbox: { outlook: 'inbox', gmail: 'inbox', gmailWord: 'in:inbox' },
  sent: { outlook: 'sentitems', gmail: 'sent', gmailWord: 'in:sent' },
  drafts: { outlook: 'drafts', gmail: 'drafts', gmailWord: 'in:drafts' },
  archive: { outlook: 'archive', gmail: 'search/in%3Aarchive', gmailWord: 'in:archive' },
  junk: { outlook: 'junkemail', gmail: 'spam', gmailWord: 'in:spam' },
  trash: { outlook: 'deleteditems', gmail: 'trash', gmailWord: 'in:trash' },
}

export const isPlace = (value: unknown): value is MailWebPlace =>
  typeof value === 'string' && Object.hasOwn(FOLDERS, value)

export function folderUrl(box: Box, folder: MailWebPlace, current = ''): string {
  const url = base(box, current)
  if (box.provider === 'gmail-web') return `${url.href}#${FOLDERS[folder].gmail}`
  const name = FOLDERS[folder].outlook
  return box.provider === 'owa' ? `${url.href}?path=/mail/${name}` : `${url.href}${name}`
}

/** The standard folder itself and a conversation opened inside it. */
export function atSentItems(box: Box, url: string): boolean {
  const sent = folderUrl(box, 'sent', url)
  return url === sent || url.startsWith(sent + '/id/')
}

/** Opens one message by its key; null where the page has no address for it. */
export function messageUrl(box: Box, key: string, current = ''): string | null {
  const url = base(box, current)
  if (box.provider === 'gmail-web') {
    return /^[0-9a-zA-Z]+$/.test(key) ? `${url.href}#all/${key}` : null
  }
  if (box.provider === 'owa' || !/^[A-Za-z0-9+/=_-]{20,}$/.test(key)) return null
  return `${url.href}inbox/id/${encodeURIComponent(key)}`
}

export const gmailSearchUrl = (
  box: Box,
  text: string,
  current = '',
  folder?: MailWebPlace,
): string => {
  const words = folder ? `${FOLDERS[folder].gmailWord} ${text}` : text
  return `${base(box, current).href}#search/${encodeURIComponent(words)}`
}

/** The page to write a mail in, filled in. */
export function composeUrl(box: Box, mail: Mail, current = ''): string {
  const url = base(box, current)
  const list = (people: { email: string }[]): string => people.map((p) => p.email).join(',')
  const fields: [string, string][] = [
    ['to', list(mail.to)],
    ['cc', list(mail.cc)],
    ['bcc', list(mail.bcc)],
    [box.provider === 'gmail-web' ? 'su' : 'subject', mail.subject],
  ]
  if (encodeURIComponent(mail.text).length <= MAX_BODY_IN_URL) fields.push(['body', mail.text])
  // Not URLSearchParams: it writes a space as "+", which these pages show as a plus.
  const query = fields
    .filter(([, value]) => value)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join('&')
  if (box.provider === 'gmail-web') return `${url.href}?view=cm&fs=1&tf=cm&${query}`
  if (box.provider === 'owa') return `${url.href}?path=/mail/action/compose&${query}`
  return `${url.href}deeplink/compose?${query}`
}

/** From CSS pixels of the renderer to the pixels of the window, never outside of it. */
export function viewBounds(
  bounds: MailWebBounds,
  zoom: number,
  content: { width: number; height: number },
): MailWebBounds {
  const edge = (value: number, max: number): number =>
    Math.max(0, Math.min(max, Math.round(value * zoom)))
  const x = edge(bounds.x, content.width)
  const y = edge(bounds.y, content.height)
  return {
    x,
    y,
    width: edge(bounds.x + bounds.width, content.width) - x,
    height: edge(bounds.y + bounds.height, content.height) - y,
  }
}

/**
 * Whether the sign-in page of a mailbox may ask for a passkey. Only Windows has a window for that. On
 * macOS and Linux an app like this gets no passkeys of the computer or of a password manager, and no
 * PIN for a security key, so the page of Microsoft would wait for good. When it hears that there are
 * none, it offers another way by itself. Google shows another way next to it, and takes a security
 * key without a PIN.
 */
export const canUsePasskeys = (box: Pick<MailWebBox, 'provider'>, platform: string): boolean =>
  platform === 'win32' || box.provider === 'gmail-web'
