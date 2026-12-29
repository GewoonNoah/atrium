import { createHash } from 'node:crypto'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, BrowserWindow, nativeImage, shell, type NativeImage } from 'electron'
import { loadImage } from './assets'
import { readJson, writeJson } from './jsonFile'
import { dressMenu } from './linuxMenu'
import type { TrayIcon } from './tray'
import { icoOf, packPictures, parsePictures, type IconPictures } from './util/iconPictures'
import { shortcutIcon } from './util/shortcuts'

const isMac = process.platform === 'darwin'
const isWindows = process.platform === 'win32'
const isLinux = process.platform === 'linux'

function trayImage(pictures: IconPictures): NativeImage {
  const image = nativeImage.createEmpty()
  for (const [size, png] of Object.entries(pictures)) {
    const scaleFactor = Number(size) / 16
    if (scaleFactor <= 3)
      image.addRepresentation({
        scaleFactor,
        width: Number(size),
        height: Number(size),
        buffer: png,
      })
  }
  return image
}

/**
 * The icon of Atrium in the colours somebody chose (Settings, Appearance). The page draws it, and it
 * is kept here, because the window and the tray are there before the page is.
 */
export class AppIcon {
  private pictures: IconPictures | null = null
  /** The same as a file, on Windows and Linux. */
  private saved: string | null = null
  private work: Promise<void> = Promise.resolve()
  private readonly dir = join(app.getPath('userData'), 'app-icon')
  private readonly store = join(this.dir, 'pictures.json')

  constructor(private readonly tray: TrayIcon) {
    // Also documents, sign-ins and calls, which have windows of their own.
    app.on('browser-window-created', (_event, win) => {
      if (this.pictures && !isMac) win.setIcon(this.windowIcon())
    })
  }

  /** The icon that somebody chose, as a file for the system, or null for the one of Atrium. */
  get file(): string | null {
    return this.saved
  }

  /** The icon of last time, for before there is a window. */
  async load(): Promise<void> {
    const pictures = parsePictures(await readJson(this.store))
    if (!pictures) return
    await this.use(pictures).catch((error: unknown) => console.warn('No own icon:', error))
  }

  /** After the start: an update can have made the shortcuts and the menu entry again. */
  refresh(): void {
    this.then(async () => {
      if (this.pictures) await this.outside()
    })
  }

  /** What a page drew, or null for the icon that Atrium comes with. */
  set(raw: unknown): void {
    const next = parsePictures(raw)
    if (raw !== null && !next) return
    this.then(async () => {
      // Every window sends it when it opens.
      const text = (p: IconPictures | null): string => JSON.stringify(p && packPictures(p))
      if (text(next) === text(this.pictures)) return
      await this.use(next)
      if (next) await writeJson(this.store, packPictures(next))
      else await rm(this.store, { force: true })
      await this.outside()
    })
  }

  /** One after the other, so the last choice is the one that stays. */
  private then(step: () => Promise<void>): void {
    this.work = this.work
      .then(step)
      .catch((error: unknown) => console.warn('The icon could not be changed:', error))
  }

  private async use(pictures: IconPictures | null): Promise<void> {
    let saved: string | null = null
    const data = pictures && (isWindows ? icoOf(pictures) : isLinux ? pictures[256] : null)
    if (data) {
      // The system remembers an icon by its name, so other colours need another one.
      const id = createHash('sha256').update(data).digest('hex').slice(0, 12)
      saved = join(this.dir, `atrium-${id}.${isWindows ? 'ico' : 'png'}`)
      await mkdir(this.dir, { recursive: true })
      await writeFile(saved, data)
    }
    this.pictures = pictures
    this.saved = saved
    if (isMac) {
      // The one of the app itself comes back at the next start.
      const large = pictures?.[512]
      app.dock?.setIcon(large ? nativeImage.createFromBuffer(large) : loadImage('icon.png'))
      return
    }
    for (const win of BrowserWindow.getAllWindows()) win.setIcon(this.windowIcon())
    this.tray.setImage(pictures && trayImage(pictures))
  }

  private windowIcon(): NativeImage | string {
    if (this.saved) return this.saved
    const large = this.pictures?.[256]
    return large ? nativeImage.createFromBuffer(large) : loadImage('icon.png')
  }

  /** Where the system shows the icon while Atrium is closed. A Mac has no way to change that. */
  private async outside(): Promise<void> {
    // Not of an Electron that runs the code of a developer.
    const used = isWindows && app.isPackaged ? await this.dressShortcuts() : []
    if (isLinux && app.isPackaged) await dressMenu(this.saved)
    for (const name of await readdir(this.dir).catch(() => [])) {
      const path = join(this.dir, name)
      if (/\.(ico|png)$/.test(name) && path !== this.saved && !used.includes(path))
        await rm(path, { force: true })
    }
  }

  /** Gives the icons that are still in use, because a shortcut could not be changed. */
  private async dressShortcuts(): Promise<string[]> {
    const used: string[] = []
    const data = app.getPath('appData')
    const windows = join(data, 'Microsoft/Windows')
    const places = [
      app.getPath('desktop'),
      join(windows, 'Start Menu/Programs'),
      join(windows, 'SendTo'),
      join(data, 'Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar'),
    ]
    for (const place of places) {
      const names = await readdir(place).catch(() => [])
      for (const name of names.filter((n) => n.toLowerCase().endsWith('.lnk'))) {
        const path = join(place, name)
        try {
          const link = shell.readShortcutLink(path)
          const icon = shortcutIcon(link, process.execPath, this.dir, this.saved)
          if (!icon) continue
          const done = shell.writeShortcutLink(path, 'update', { target: link.target, ...icon })
          if (!done && link.icon) used.push(link.icon)
        } catch {
          // A shortcut to something that is not a file, or one that only an administrator changes.
        }
      }
    }
    return used
  }
}
