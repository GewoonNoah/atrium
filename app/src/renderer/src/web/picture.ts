import { PHONE_QUERY } from '@/lib/screen'
import { fromBase64, openCopy, sealCopy, text, toBase64, utf8 } from './crypto'
import { COPY, COPY_DAYS, keepsCopy, PICTURE, skipsCopy, type WebSession } from './session'

/**
 * The chat list as it was drawn last time. start.ts puts it on the page at once, before the app is
 * read; the app draws the same list from the copy (copy.ts) in its place. It has nothing that is
 * not in that copy, is sealed in the same way, and goes when the copy goes.
 */
interface Picture {
  at: number
  /** The styles of another version may not fit it. */
  build: string
  phone: boolean
  html: string
}

declare global {
  interface Window {
    /** The chat that was tapped in the picture; the app opens it. */
    atriumTapped?: string
  }
}

/** What a chat may show: all, all but its words, or nothing. */
export type Shows = 'all' | 'name' | 'nothing'

const place = (host: string): string => `${host}|picture`
const build = (): string =>
  document.querySelector<HTMLMetaElement>('meta[name="atrium-build"]')?.content ?? ''
const onPhone = (): boolean => window.matchMedia(PHONE_QUERY).matches

/** The right side while no chat is open, which is how the app starts. */
let emptyPane = ''
export function rememberEmptyPane(): void {
  const pane = document.querySelector('.shell > .thread')
  if (pane?.querySelector(':scope > .empty')) emptyPane = pane.outerHTML
}

/** The inbox on the screen as text, or null when it does not show the top of the list. */
export function drawPicture(shows: (key: string) => Shows): string | null {
  const shell = document.querySelector('#root > .app > .shell')
  const list = shell?.querySelector('.inbox > .inbox-list')
  if (!shell || !list || list.scrollTop > 0 || !list.querySelector('[data-key]')) return null
  rememberEmptyPane()

  const copy = shell.cloneNode(true) as HTMLElement
  copy.className = 'shell'
  // The app starts without a chat open.
  for (const part of [...copy.children])
    if (!part.matches('.rail, .inbox, .phone-bar')) part.remove()
  copy.insertAdjacentHTML('beforeend', emptyPane || '<main class="thread"></main>')
  for (const row of copy.querySelectorAll<HTMLElement>('[data-key]')) {
    const may = shows(row.dataset.key ?? '')
    row.classList.remove('active', 'cursor', 'selected')
    row.removeAttribute('aria-current')
    if (may === 'name') row.querySelectorAll('.row-preview').forEach((p) => p.replaceChildren())
    // The list gives every row a place of its own; here they simply follow each other.
    const item = row.closest('.row-wrap')?.parentElement
    if (may === 'nothing') item?.remove()
  }
  for (const wrap of copy.querySelectorAll('.inbox-list .row-wrap')) {
    const item = wrap.parentElement
    if (item) Object.assign(item.style, { position: 'static', visibility: '' })
  }
  copy
    .querySelectorAll('.row-tools, .swipe-actions, .swipe-hint, .inbox-health > :has(.syncing)')
    .forEach((part) => part.remove())
  // Photos come from the computer, and are never kept here.
  for (const img of copy.querySelectorAll('img'))
    if (!img.getAttribute('src')?.startsWith('/assets/')) img.remove()
  return `<div class="app" aria-hidden="true"><div class="titlebar"></div>${copy.outerHTML}</div>`
}

export function writePicture(session: WebSession, host: string, html: string | null): void {
  if (!html) return localStorage.removeItem(PICTURE)
  try {
    const made: Picture = { at: Date.now(), build: build(), phone: onPhone(), html }
    const sealed = sealCopy(session.dataKey, place(host), utf8(JSON.stringify(made)))
    localStorage.setItem(PICTURE, toBase64(sealed))
  } catch {
    localStorage.removeItem(PICTURE) // no room
  }
}

export function readPicture(session: WebSession, host: string): string | null {
  try {
    const raw = keepsCopy() && localStorage.getItem(PICTURE)
    if (!raw) return null
    const made = JSON.parse(
      text(openCopy(session.dataKey, place(host), fromBase64(raw))),
    ) as Picture
    const age = Date.now() - made.at
    const fits = made.build === build() && made.phone === onPhone()
    return fits && age >= 0 && age < COPY_DAYS ? made.html : null
  } catch {
    return null
  }
}

/** Only when the app goes on with the same list: startFromCopy has the same conditions. */
export function showPicture(session: WebSession, host: string): void {
  const root = document.getElementById('root')
  if (!root?.querySelector('.page-start') || skipsCopy() || !localStorage.getItem(COPY)) return
  if (!navigator.serviceWorker?.controller) return
  // Behind a passcode nothing shows, and an address or a reload can lead to another page.
  if (localStorage.getItem('atrium.lock') || location.hash || sessionStorage.getItem(REOPEN)) return
  // A window with one chat (ownWindow.ts) has no list, and one beside this can show another page.
  const query = new URLSearchParams(location.search)
  if (query.has('chat') || query.has('beside')) return
  const html = readPicture(session, host)
  if (!html) return
  root.innerHTML = html
  root.addEventListener('click', tapped)
}

/** The same key as in lib/webUpdate.ts, which needs all of the app. */
const REOPEN = 'atrium.web.reopen'

function tapped(event: Event): void {
  const row = event.target instanceof Element && event.target.closest<HTMLElement>('[data-key]')
  if (row) window.atriumTapped = row.dataset.key
}

/** The app is there: gives the chat that was tapped meanwhile. */
export function takeTapped(): string | undefined {
  document.getElementById('root')?.removeEventListener('click', tapped)
  const key = window.atriumTapped
  delete window.atriumTapped
  return key
}
