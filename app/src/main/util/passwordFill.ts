/** Which saved login belongs to which page, and what to type where. Pure, no electron imports. */

/** Companies that sign in at one place for all their sites. */
const FAMILIES = [
  [
    'microsoftonline.com',
    'microsoft.com',
    'live.com',
    'office.com',
    'office365.com',
    'outlook.com',
    'microsoft365.com',
    'windows.net',
    'cloud.microsoft',
  ],
  ['google.com', 'gmail.com', 'googlemail.com'],
]

const COUNTRY_SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'ac'])

function parse(url: string): URL | null {
  try {
    return new URL(url.includes('://') ? url : `https://${url}`)
  } catch {
    return null
  }
}

/** "login.microsoftonline.com" is "microsoftonline.com"; "x.co.uk" keeps its three parts. */
export function siteOf(host: string): string {
  const parts = host.toLowerCase().replace(/\.$/, '').split('.')
  if (parts.length <= 2) return parts.join('.')
  const [second, top] = parts.slice(-2)
  const keep = second && top && COUNTRY_SECOND_LEVEL.has(second) && top.length === 2 ? 3 : 2
  return parts.slice(-keep).join('.')
}

const isAddress = (host: string): boolean => /^[\d.]+$/.test(host) || host.includes(':')

const family = (site: string): string => {
  const i = FAMILIES.findIndex((f) => f.includes(site))
  return i < 0 ? site : `family:${i}`
}

/** Whether a saved login may be typed into this page. A name that only ends alike is not enough. */
export function sameSite(pageUrl: string, savedUrl: string): boolean {
  const page = parse(pageUrl)
  const saved = parse(savedUrl)
  if (!page || !saved || page.protocol !== 'https:' || page.username || page.password) return false
  if (isAddress(page.hostname) || isAddress(saved.hostname)) return page.hostname === saved.hostname
  return family(siteOf(page.hostname)) === family(siteOf(saved.hostname))
}

const ID = /^[A-Za-z0-9]{20,40}$/

/** A login in the list: where it is (account and item) and what to show for it. */
export interface Login {
  ref: string
  title: string
  username: string
  urls: string[]
}

export const isRef = (value: unknown): value is string => {
  if (typeof value !== 'string') return false
  const [account, item, ...rest] = value.split(':')
  return rest.length === 0 && ID.test(account ?? '') && ID.test(item ?? '')
}

const text = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.slice(0, max) : ''

/** What `op item list --format json` says. Whatever does not look right is left out. */
export function parseLogins(account: string, raw: unknown): Login[] {
  if (!ID.test(account) || !Array.isArray(raw)) return []
  const out: Login[] = []
  for (const item of raw as Record<string, unknown>[]) {
    if (!item || typeof item !== 'object' || !ID.test(text(item.id, 40))) continue
    const urls = Array.isArray(item.urls)
      ? (item.urls as { href?: unknown }[]).map((u) => text(u?.href, 2048)).filter(Boolean)
      : []
    out.push({
      ref: `${account}:${text(item.id, 40)}`,
      title: text(item.title, 120),
      username: text(item.additional_information, 320),
      urls: urls.slice(0, 20),
    })
  }
  return out
}

export interface Option {
  ref: string
  title: string
  username: string
}

export interface Choices {
  options: Option[]
  /** The one that is the mailbox itself, when there is exactly one. Without it, a person picks. */
  auto: string | null
}

/** The logins that fit the page. Those of this very address go first. */
export function choicesFor(logins: Login[], pageUrl: string, address: string): Choices {
  const here = logins.filter((l) => l.urls.some((u) => sameSite(pageUrl, u)))
  const mine = (l: Login): boolean =>
    !!address && l.username.toLowerCase() === address.toLowerCase()
  const sorted = [...here].sort((a, b) => Number(mine(b)) - Number(mine(a)))
  const own = sorted.filter(mine)
  return {
    options: sorted.slice(0, 30).map(({ ref, title, username }) => ({ ref, title, username })),
    auto: own.length === 1 ? own[0]!.ref : null,
  }
}

export interface Secrets {
  username: string
  password: string
  /** The code that is valid now, when the login has one. */
  code: string
  urls: string[]
}

/** What `op item get --format json` says about one login. Null when there is no password. */
export function parseSecrets(raw: unknown): Secrets | null {
  const item = raw as { fields?: unknown; urls?: unknown } | null
  if (!item || !Array.isArray(item.fields)) return null
  let username = ''
  let password = ''
  let code = ''
  for (const f of item.fields as Record<string, unknown>[]) {
    if (!f || typeof f !== 'object') continue
    if (f.purpose === 'USERNAME') username = text(f.value, 320)
    else if (f.purpose === 'PASSWORD') password = text(f.value, 1024)
    else if (f.type === 'OTP' && /^\d{4,10}$/.test(text(f.totp, 12))) code = text(f.totp, 12)
  }
  if (!password) return null
  const urls = Array.isArray(item.urls)
    ? (item.urls as { href?: unknown }[]).map((u) => text(u?.href, 2048)).filter(Boolean)
    : []
  return { username, password, code, urls }
}

/**
 * Runs in the page: finds the field that is asked for now, puts the cursor in it and says which it
 * is. It reads no values and carries none. Only fields that can be seen count.
 */
const VISIBLE = `const visible = (el) => {
    const r = el.getBoundingClientRect()
    const s = getComputedStyle(el)
    return r.width > 4 && r.height > 4 && s.visibility !== 'hidden' && s.display !== 'none' &&
      s.opacity !== '0' && !el.disabled && !el.readOnly
  }
`

/**
 * "Use a verification code", and before it "I can't use my Microsoft Authenticator app right now".
 * By their names in the page, else by their words in English or Dutch.
 */
const USE_CODE = `const said = (selector, words) =>
    [...document.querySelectorAll(selector)].find((el) => visible(el) && words.test(el.textContent))
  const method = () => [...document.querySelectorAll('[data-value="PhoneAppOTP"]')].find(visible) ||
    said('[role="button"], [role="listitem"] button', /verification code|verificatiecode/i)
  const otherWay = () => [...document.querySelectorAll('#signInAnotherWay')].find(visible) ||
    said('a[href="#"], a[href$="/login#"]', /(can.t use|kan mijn).*Authenticator/i)
`

/** Runs in the page: goes on from the app of Microsoft to the field for a code. */
export const USE_CODE_SCRIPT = `(() => {
  ${VISIBLE}
  ${USE_CODE}
  const el = method() || otherWay()
  if (el) el.click()
  return !!el
})()`

/** The pages of Microsoft that can ask which account, and never a page that only looks like them. */
export const asksAccount = (url: string): boolean =>
  /^https:\/\/login\.(microsoftonline|microsoft|live)\.com(\/|$)/i.test(url)

/**
 * Runs in the page where Microsoft asks which account: presses the one with this address, or with
 * `other` the button for one that is not in the list. Says whether it did.
 */
export const pickScript = (address: string, other = false): string => `(() => {
  ${VISIBLE}
  const wanted = ${JSON.stringify(address.trim().toLowerCase())}
  const tiles = [...document.querySelectorAll('[role="button"][data-test-id]')]
    .filter((el) => el.dataset.testId.trim().toLowerCase() === wanted && visible(el))
  const el = tiles.length === 1 ? tiles[0] : ${String(other)} ? document.querySelector('#otherTile') : null
  if (!el || !wanted) return false
  el.click()
  return true
})()`

export const FIELD_SCRIPT = `(() => {
  ${VISIBLE}
  ${USE_CODE}
  const find = (selector) => [...document.querySelectorAll(selector)].find(visible)
  const password = find('input[type="password"]')
  const code = find('input[name="otc"], input[name="totpPin"], input[name="idTxtBx_SAOTCC_OTC"], input[autocomplete="one-time-code"]')
  const name = find('input[name="loginfmt"], input[type="email"], input[name="identifier"], input[autocomplete="username"], input[name="username"], input[name="login"]')
  // "Stay signed in?" of Microsoft: a page without a field, where the button is the answer.
  if (!password && !code && !name && find('#KmsiCheckboxField, #KmsiDescription')) return 'stay'
  if (!password && !code && !name && find('#otherTile')) return 'account'
  // Microsoft waits for its app on a phone: the way to the list, and in the list the one with a code.
  if (!password && !code && !name) {
    if (method()) return 'methods'
    if (otherWay()) return 'app'
  }
  const found = password ? ['password', password] : code ? ['code', code] : name ? ['name', name] : null
  if (!found) return null
  found[1].focus()
  if (found[1].select) found[1].select()
  return found[0]
})()`

/** Runs in the page: whether it says that what was typed is not right. It reads no values. */
export const REFUSED_SCRIPT = `(() => {
  ${VISIBLE}
  return [...document.querySelectorAll('#usernameError, #passwordError, #idSpan_SAOTCC_Error_OTC, form [role="alert"], form [aria-invalid="true"]')]
    .some((el) => visible(el) && (el.tagName === 'INPUT' || !!el.textContent.trim()))
})()`

/** The page of Microsoft that asks for a passkey, which only the computer or a phone can give. */
export const asksPasskey = (url: string): boolean => {
  const page = parse(url)
  return !!page && siteOf(page.hostname) === 'microsoft.com' && /\/fido(\/|$)/i.test(page.pathname)
}

/**
 * Runs in the page after something was typed: presses the button that goes on ("Next", "Sign in"),
 * or sends the form. Says whether it found one. It carries and reads no values.
 */
export const SUBMIT_SCRIPT = `(() => {
  ${VISIBLE}
  const el = document.activeElement
  const own = el && el.form
  const named = [...document.querySelectorAll('#idSIButton9, #idSubmit_SAOTCC_Continue, #identifierNext button, #passwordNext button, #totpNext button')].find(visible)
  const inForm = own && [...own.querySelectorAll('button[type="submit"], input[type="submit"]')].find(visible)
  const button = named || inForm
  if (button) { button.click(); return true }
  if (own) { own.requestSubmit(); return true }
  return false
})()`
