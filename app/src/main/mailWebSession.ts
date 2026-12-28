import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  app,
  session,
  type BrowserWindow,
  type DownloadItem,
  type Session,
  type WebContents,
  type WebPreferences,
  type WindowOpenHandlerResponse,
} from 'electron'
import type { MailWebBox } from '../shared/ipc'
import { hideWithTheLock } from './beside'
import { applyProxy } from './proxy'
import { openExternalSafely } from './security'
import {
  canUsePasskeys,
  isHttps,
  mailPartition,
  partitionFolder,
  popupTarget,
} from './util/mailWebUrls'
import { sanitizeFileName } from './util/names'
import { privateTemp } from './util/tempDir'
import { browserUserAgent } from './util/userAgent'

/** Putting text on the clipboard; reading it is another permission. */
const COPY = 'clipboard-sanitized-write'
const MAX_WINDOWS = 5

/** Pages a person looks at. Only these may start a download; one that Atrium drives may not. */
const userPages = new WeakSet<WebContents>()
const ready = new Map<string, Session>()
/** Pages where Atrium just pressed Download. The next file of such a page is for Atrium. */
const expected = new Map<WebContents, (item: DownloadItem) => void>()

/** What a crash or a power cut left behind goes once, before the first file of this start. */
let leftovers: Promise<void> | undefined
async function removeLeftovers(root: string): Promise<void> {
  for (const name of await readdir(root).catch(() => [])) {
    await rm(join(root, name), { recursive: true, force: true }).catch(() => undefined)
  }
}

export interface Expected {
  file: Promise<{ type: string; data: Buffer }>
  /** Ends it, and takes away what was on the disk. */
  stop: () => Promise<void>
}

/** Takes the next file that a page downloads, of at most `max` bytes, instead of saving it. */
export async function expectFile(contents: WebContents, max: number): Promise<Expected> {
  const root = await privateTemp(app.getPath('temp'), 'atrium-file')
  await (leftovers ??= removeLeftovers(root))
  const dir = await mkdtemp(join(root, 'file-'))
  const path = join(dir, 'file')
  let busy: DownloadItem | undefined
  let take: (item: DownloadItem) => void = () => undefined
  const file = new Promise<{ type: string; data: Buffer }>((resolve, reject) => {
    take = (item) => {
      expected.delete(contents)
      busy = item
      item.setSavePath(path)
      let large = false
      const check = (): void => {
        large ||= Math.max(item.getReceivedBytes(), item.getTotalBytes()) > max
        if (large) item.cancel()
      }
      item.on('updated', check)
      item.once('done', (_event, state) => {
        busy = undefined
        if (large) reject(new Error('This file is too large to get from here.'))
        else if (state !== 'completed') reject(new Error('The page did not give this file.'))
        else {
          const type = item.getMimeType()
          readFile(path).then((data) => resolve({ type, data }), reject)
        }
      })
      check()
    }
  })
  // Nobody may be waiting for it any more.
  file.catch(() => undefined)
  expected.set(contents, take)
  return {
    file,
    stop: async () => {
      if (expected.get(contents) === take) expected.delete(contents)
      busy?.cancel()
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    },
  }
}

/** A page can open a file in a new window to download it. */
function opensFile(contents: WebContents, url: string): boolean {
  if (!expected.has(contents) || !isHttps(url)) return false
  contents.downloadURL(url)
  return true
}

/** Everything a page of a mailbox gets: no preload, so never the bridge of Atrium. */
export const pagePreferences = (ses: Session, box: MailWebBox): WebPreferences => ({
  session: ses,
  ...(!canUsePasskeys(box, process.platform) && { disableBlinkFeatures: 'WebAuth' }),
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  webviewTag: false,
  navigateOnDragDrop: false,
  safeDialogs: true,
})

/** The session of a mailbox, which stays on this computer so people stay signed in. */
export async function mailSession(id: string): Promise<Session> {
  let ses = ready.get(id)
  if (!ses) {
    ses = session.fromPartition(mailPartition(id))
    ready.set(id, ses)
    ses.setUserAgent(browserUserAgent(ses.getUserAgent()))
    ses.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === COPY))
    ses.setPermissionCheckHandler((_wc, permission) => permission === COPY)
    ses.setDevicePermissionHandler(() => false)
    ses.on('will-download', (event, item, contents) => {
      const take = contents && expected.get(contents)
      if (take) return take(item)
      if (!contents || !userPages.has(contents)) {
        event.preventDefault()
        return
      }
      // Without a path Electron asks for one.
      item.setSaveDialogOptions({
        defaultPath: join(app.getPath('downloads'), sanitizeFileName(item.getFilename())),
      })
    })
  }
  await applyProxy(ses).catch(() => undefined)
  return ses
}

/** After a change of the proxy; connections that are open would keep the old one. */
export async function renewMailProxies(): Promise<void> {
  for (const ses of ready.values()) {
    await applyProxy(ses).catch(() => undefined)
    await ses.closeAllConnections().catch(() => undefined)
  }
}

export async function clearMailSession(id: string): Promise<void> {
  const ses = ready.get(id) ?? session.fromPartition(mailPartition(id))
  await ses.closeAllConnections()
  await ses.clearData()
  await ses.clearStorageData()
  await ses.clearCache()
  await ses.clearAuthCache()
  await ses.cookies.flushStore()
}

/** Sign-ins of mailboxes that were removed while Atrium was closed. Only before any is in use. */
export async function removeLeftSessions(used: string[]): Promise<void> {
  const root = join(app.getPath('sessionData'), 'Partitions')
  const keep = new Set([...used, ...ready.keys()].map(partitionFolder))
  const names = await readdir(root).catch(() => [])
  for (const name of names) {
    if (!/^mail-[a-z0-9_-]{1,64}$/.test(name) || keep.has(name)) continue
    await rm(join(root, name), { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Top-level pages are https only. Any host: an organisation signs in on its own page. */
function guardNavigation(contents: WebContents): void {
  contents.on('will-navigate', (event) => {
    if (!isHttps(event.url)) event.preventDefault()
  })
  contents.on('will-redirect', (event) => {
    if (event.isMainFrame && !isHttps(event.url)) event.preventDefault()
  })
  contents.on('will-attach-webview', (event) => event.preventDefault())
}

/** A page that Atrium drives by itself opens nothing, and saves only a file that Atrium asked for. */
export function guardHelper(contents: WebContents): void {
  guardNavigation(contents)
  // Outlook asks whether to leave a mail that is not finished. Nobody is there to say so, and the page
  // would stay at that mail for good.
  contents.on('will-prevent-unload', (event) => event.preventDefault())
  contents.setWindowOpenHandler(({ url }) => {
    opensFile(contents, url)
    return { action: 'deny' }
  })
}

/** A page a person uses. Windows it opens share its sign-in and are in `windows` while open. */
export function guardUserPage(
  contents: WebContents,
  box: MailWebBox,
  windows: Set<BrowserWindow>,
  inView: () => boolean,
): void {
  const guard = (page: WebContents): void => {
    userPages.add(page)
    guardNavigation(page)
    page.setWindowOpenHandler(({ url }): WindowOpenHandlerResponse => {
      if (opensFile(page, url)) return { action: 'deny' }
      const target = popupTarget(box, url, page.getURL())
      if (target === 'deny' || !inView()) return { action: 'deny' }
      if (target === 'browser') {
        openExternalSafely(url)
        return { action: 'deny' }
      }
      if (windows.size >= MAX_WINDOWS) return { action: 'deny' }
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 900,
          height: 720,
          title: box.name,
          autoHideMenuBar: true,
          webPreferences: pagePreferences(contents.session, box),
        },
      }
    })
    page.on('did-create-window', (win) => {
      windows.add(win)
      hideWithTheLock(win)
      win.on('closed', () => windows.delete(win))
      win.setMenu(null)
      // The page must not name the window: the host is what a person can trust.
      win.on('page-title-updated', (event) => event.preventDefault())
      win.webContents.on('did-navigate', (_event, url) => {
        if (isHttps(url)) win.setTitle(`${box.name} · ${new URL(url).hostname}`)
      })
      guard(win.webContents)
    })
  }
  guard(contents)
}
