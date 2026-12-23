import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, nativeTheme, session } from 'electron'
import type { CoreConnection } from '../shared/ipc'
import { locale } from './lang'
import { documentPage, kindOf } from '../shared/office/page'
import { checkFiles, saveInto } from './saveMedia'
import { openExternalSafely } from './security'
import { isCoreMailFileUrl, isCoreMediaUrl } from './util/urls'
import { readZip } from './util/zip'

const MAX_OFFICE = 60 * 1024 * 1024

/**
 * Shows a document of a chat or a mail in a window of its own. A PDF gets the reader that is in Chromium; Word, Excel,
 * csv and text become a page without scripts. The window runs in a sandbox and has no access to
 * Atrium or the internet. The file is a copy that goes when the window closes.
 */
export async function openFile(file: unknown, core: CoreConnection | null): Promise<void> {
  const list = checkFiles(
    [file],
    core,
    (url, base) => isCoreMediaUrl(url, base) || isCoreMailFileUrl(url, base),
  )
  if (!core) return
  const root = join(app.getPath('temp'), 'atrium-reader')
  await mkdir(root, { recursive: true, mode: 0o700 })
  if (windows.size === 0) {
    // What a crash or a power cut left behind.
    for (const name of await readdir(root)) {
      await rm(join(root, name), { recursive: true, force: true }).catch(() => undefined)
    }
  }
  const dir = await mkdtemp(join(root, 'file-'))
  const clean = (): void => void rm(dir, { recursive: true, force: true }).catch(() => undefined)
  const [path] = await saveInto(dir, list, core)
  const name = list[0]?.name ?? ''
  let page: string | null = null
  try {
    if (path) page = await pageOf(path, name)
  } catch {
    page = null
  }
  if (!page) {
    clean()
    throw new Error('Atrium cannot show this file. Save it to open it elsewhere.')
  }
  const pdf = page === path
  const ses = session.fromPartition('reader') // in memory, apart from the app's own
  ses.setPermissionRequestHandler((_contents, _permission, done) => done(false))
  const win = new BrowserWindow({
    width: 960,
    height: 1080,
    title: name || 'Atrium',
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1c1f' : '#ffffff',
    webPreferences: {
      session: ses,
      plugins: pdf,
      javascript: pdf,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  windows.add(win)
  const address = pathToFileURL(page).href
  win.on('page-title-updated', (event) => event.preventDefault())
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (url.split('#')[0] === address) return
    event.preventDefault()
    openExternalSafely(url)
  })
  win.on('closed', () => {
    windows.delete(win)
    clean()
  })
  await win.loadURL(address)
}

const windows = new Set<BrowserWindow>()

/** The file to load: the PDF itself, or a page made of another document. Null when it is neither. */
async function pageOf(path: string, name: string): Promise<string | null> {
  const kind = kindOf(name)
  if (!kind) {
    // Some programs write a few bytes before the header; readers accept it within the first 1 kB.
    return (await readFile(path)).subarray(0, 1024).includes('%PDF-') ? path : null
  }
  if ((await stat(path)).size > MAX_OFFICE) return null
  const html = documentPage(kind, await readFile(path), name, locale() ?? app.getLocale(), readZip)
  const page = `${path}.page.html`
  await writeFile(page, html, { mode: 0o600 })
  return page
}
