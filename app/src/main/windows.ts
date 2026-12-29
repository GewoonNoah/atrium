import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { app, BrowserWindow, nativeTheme, screen, webContents, type WebContents } from 'electron'
import { READER_ORIGIN } from '../shared/csp'
import { IPC, NO_TITLE_BAR, type WindowColors } from '../shared/ipc'
import { loadImage } from './assets'
import { readJson, writeJsonSync } from './jsonFile'
import { APP_ORIGIN } from './protocol'
import { guardPage } from './pageGuard'
import { reveal } from './reveal'
import { lockDownNavigation } from './security'
import { fitBounds, nextRequest, parseBounds, type SavedBounds } from './util/bounds'
import { managesWindows } from './util/linux'
import {
  MAX_PAGE_WINDOWS,
  pageQuery,
  parsePages,
  parsePlace,
  placeOf,
  type SavedPage,
} from './util/pageWindows'

const isMac = process.platform === 'darwin'
const TITLEBAR_HEIGHT = 36
const hasTitleBar = !managesWindows(process.platform, process.env)
const SAVE_DELAY_MS = 400
/** Where each next conversation window lands, so they do not hide one another. */
const CASCADE = 28

interface WindowState {
  main?: SavedBounds
  chat?: SavedBounds
  /** The size of the last window with a page of its own. */
  page?: SavedBounds
  /** The ones that open again at the next start. */
  pages?: SavedPage[]
}

type Kind = 'main' | 'chat' | 'page'
const SIZES: Record<Kind, { width: number; height: number; minHeight: number }> = {
  main: { width: 1360, height: 860, minHeight: 480 },
  chat: { width: 520, height: 760, minHeight: 420 },
  page: { width: 1200, height: 800, minHeight: 480 },
}

export interface WindowsOptions {
  devUrl: string | null
  stateFile: string
  /** Closing the window keeps Atrium running (tray on, or macOS). */
  keepRunning: () => boolean
  isQuitting: () => boolean
  /** Windows is logging off or shutting down: closing must not be held back. */
  onSessionEnd: () => void
}

/** What the page says its colours are; null for anything else than two colours. */
export function windowColors(value: unknown): WindowColors | null {
  if (typeof value !== 'object' || value === null) return null
  const { page, symbols } = value as Record<string, unknown>
  const ok = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)
  return ok(page) && ok(symbols) ? { page, symbols } : null
}

const inSight = (win: BrowserWindow): boolean =>
  !win.isDestroyed() && win.isVisible() && !win.isMinimized()

/** Null until the page is there: then the standard look counts. */
let colors: WindowColors | null = null

function chrome(): { background: string; color: string; symbolColor: string; height: number } {
  const standard = nativeTheme.shouldUseDarkColors
    ? { page: '#0F1115', symbols: '#B3B9C4' }
    : { page: '#FFFFFF', symbols: '#4B5160' }
  const { page, symbols } = colors ?? standard
  // Nothing behind the window buttons: the page is there (styles/titlebar.css).
  return { background: page, color: '#00000000', symbolColor: symbols, height: TITLEBAR_HEIGHT }
}

function installZoomKeys(win: BrowserWindow): void {
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.control || input.alt) return
    const zoom = win.webContents.getZoomLevel()
    if (input.key === '0') win.webContents.setZoomLevel(0)
    else if (input.key === '+' || input.key === '=')
      win.webContents.setZoomLevel(Math.min(3, zoom + 0.5))
    else if (input.key === '-') win.webContents.setZoomLevel(Math.max(-3, zoom - 0.5))
    else return
    event.preventDefault()
  })
}

/** Makes the window report the size that was asked for (see nextRequest). */
function settleSize(win: BrowserWindow, wanted: { width: number; height: number }): void {
  let requested = { ...wanted }
  for (let i = 0; i < 4; i += 1) {
    const { width, height } = win.getBounds()
    const next = nextRequest(wanted, { width, height }, requested)
    if (!next) return
    requested = next
    win.setSize(next.width, next.height)
  }
}

/**
 * F5 loads the page again; the page guard takes care of a bad moment for it. Ctrl+R and
 * Ctrl+Shift+R are shortcuts of the page itself: reply, and record a voice message.
 */
function installReloadKeys(win: BrowserWindow): void {
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.alt || input.key !== 'F5') return
    event.preventDefault()
    if (input.shift) win.webContents.reloadIgnoringCache()
    else win.webContents.reload()
  })
}

/** Escape inside a document of the viewer never reaches the page itself, so it is passed on. */
function installReaderKeys(win: BrowserWindow): void {
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.key !== 'Escape') return
    let frame = win.webContents.focusedFrame
    while (frame && !frame.url.startsWith(`${READER_ORIGIN}/`)) frame = frame.parent
    if (!frame) return
    event.preventDefault()
    win.webContents.send(IPC.leaveFile)
  })
}

/** The main window, one window per conversation, and windows with any page of Atrium. */
export class Windows {
  private main: BrowserWindow | null = null
  private readonly chats = new Map<string, BrowserWindow>()
  private readonly pages = new Map<BrowserWindow, SavedPage>()
  private state: WindowState = {}
  private readonly devOrigin: string | null
  private hidden = false
  /** The pages that are in the middle of something, such as a call. */
  private readonly busy = new Set<number>()

  constructor(private readonly options: WindowsOptions) {
    this.devOrigin = options.devUrl ? new URL(options.devUrl).origin : null
    // Also documents, sign-ins and what a web mailbox opens, which have windows of their own.
    app.on('browser-window-created', (_event, win) => {
      if (this.hidden) win.setContentProtection(true)
    })
  }

  async loadState(): Promise<void> {
    const raw = (await readJson(this.options.stateFile)) as Record<string, unknown> | undefined
    this.state = {
      main: parseBounds(raw?.main) ?? undefined,
      chat: parseBounds(raw?.chat) ?? undefined,
      page: parseBounds(raw?.page) ?? undefined,
      pages: parsePages(raw?.pages),
    }
  }

  get mainWindow(): BrowserWindow | null {
    return this.main && !this.main.isDestroyed() ? this.main : null
  }

  all(): BrowserWindow[] {
    return [...this.whole(), ...this.chats.values()].filter((win) => !win.isDestroyed())
  }

  /** The windows with all of Atrium in them, so not the ones for one chat. */
  whole(): BrowserWindow[] {
    return [this.mainWindow, ...this.pages.keys()].filter(
      (win): win is BrowserWindow => !!win && !win.isDestroyed(),
    )
  }

  /** The one of those that this page is in. */
  wholeOf(page: WebContents): BrowserWindow | undefined {
    return this.whole().find((win) => win.webContents === page)
  }

  broadcast(channel: string, payload: unknown, to = this.all()): void {
    for (const win of to) {
      // A page that is reloading or has crashed cannot take a message; the others still must.
      try {
        if (!win.webContents.isCrashed()) win.webContents.send(channel, payload)
      } catch {
        // It asks again with getConnection when it has loaded.
      }
    }
  }

  /** What a page says about itself: a restart would break something off, or lose it. */
  setBusy(page: number, on: boolean): void {
    if (on) this.busy.add(page)
    else this.busy.delete(page)
  }

  get isBusy(): boolean {
    const own = this.all()
    return (
      own.some((win) => this.busy.has(win.webContents.id)) ||
      webContents.getAllWebContents().some((page) => page.isCurrentlyAudible()) ||
      // Such as a sign-in or a document.
      BrowserWindow.getAllWindows().some((win) => win.isVisible() && !own.includes(win))
    )
  }

  get inSight(): boolean {
    return this.all().some(inSight)
  }

  get mainInSight(): boolean {
    return !!this.mainWindow && inSight(this.mainWindow)
  }

  /** The conversations in a window of their own that are in sight. */
  get openChats(): string[] {
    return [...this.chats].filter(([, win]) => inSight(win)).map(([key]) => key)
  }

  /** Screenshots, recordings and shared screens leave Atrium out. Does nothing on Linux. */
  hideFromCapture(on: boolean): void {
    this.hidden = on
    for (const win of BrowserWindow.getAllWindows()) win.setContentProtection(on)
  }

  /** The page has these colours now, such as after another theme or a background of your own. */
  setColors(value: unknown): void {
    const next = windowColors(value)
    if (!next || JSON.stringify(next) === JSON.stringify(colors)) return
    colors = next
    this.updateChrome()
  }

  /** The title bars follow the theme on Windows and Linux. */
  updateChrome(): void {
    if (isMac) return
    const { background, ...overlay } = chrome()
    for (const win of this.all()) {
      // Throws for a window that was made without one.
      if (hasTitleBar) win.setTitleBarOverlay(overlay)
      win.setBackgroundColor(background)
    }
  }

  private pageUrl(query?: string): string {
    const base = this.options.devUrl ?? `${APP_ORIGIN}/index.html`
    return query ? `${base}${base.includes('?') ? '&' : '?'}${query}` : base
  }

  private save(): void {
    // Until the windows of last time are back, the list is still theirs.
    if (!this.toRestore) this.state.pages = [...this.pages.values()]
    try {
      writeJsonSync(this.options.stateFile, this.state)
    } catch {
      // Not remembering a window size is not worth bothering anyone.
    }
  }

  private fit(saved: SavedBounds | undefined): SavedBounds | undefined {
    if (!saved) return undefined
    const areas = screen.getAllDisplays().map((d) => d.workArea)
    return fitBounds(saved, areas, screen.getPrimaryDisplay().workArea)
  }

  private create(kind: Kind, query?: string, bounds = this.state[kind]): BrowserWindow {
    const { background, ...overlay } = chrome()
    const size = SIZES[kind]
    const saved = this.fit(bounds)
    const width = saved?.width ?? size.width
    const height = saved?.height ?? size.height
    const beside = { main: 0, chat: this.chats.size, page: this.pages.size + 1 }[kind]
    const offset = beside * CASCADE
    const area = screen.getPrimaryDisplay().workArea
    const position =
      saved?.x !== undefined && saved.y !== undefined
        ? { x: saved.x, y: saved.y }
        : offset
          ? {
              x: area.x + Math.round((area.width - width) / 2) + offset,
              y: area.y + Math.round((area.height - height) / 2) + offset,
            }
          : {}
    const win = new BrowserWindow({
      width,
      height,
      ...position,
      // Below 720 the app shows one thing at a time, so a narrow window is fine.
      minWidth: 380,
      minHeight: size.minHeight,
      show: false,
      title: 'Atrium',
      icon: isMac ? undefined : loadImage('icon.png'),
      backgroundColor: background,
      titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
      titleBarOverlay: isMac || !hasTitleBar ? undefined : overlay,
      // In the middle above the rail, which is wide enough for them (styles/titlebar.css).
      trafficLightPosition: { x: 8, y: 11 },
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        additionalArguments: hasTitleBar ? [] : [NO_TITLE_BAR],
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // Keeps the compiled code from the first start on, instead of after a few.
        v8CacheOptions: 'bypassHeatCheck',
      },
    })
    if (process.platform === 'win32') settleSize(win, { width, height })
    if (saved?.maximized && kind !== 'chat') win.maximize()
    lockDownNavigation(win.webContents, [APP_ORIGIN, ...(this.devOrigin ? [this.devOrigin] : [])])
    // macOS has these in its View menu.
    if (!isMac) installZoomKeys(win)
    installReloadKeys(win)
    installReaderKeys(win)
    win.on('focus', () => win.flashFrame(false))
    win.on('session-end', () => this.options.onSessionEnd())

    let timer: NodeJS.Timeout | null = null
    const remember = (): void => {
      if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return
      const bounds = win.getNormalBounds()
      const entry: SavedBounds = { ...bounds, maximized: win.isMaximized() }
      if (kind === 'main') this.state.main = entry
      else this.state[kind] = { width: bounds.width, height: bounds.height }
      const page = this.pages.get(win)
      if (page) page.bounds = entry
    }
    const later = (): void => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        remember()
        this.save()
      }, SAVE_DELAY_MS)
    }
    win.on('resize', later)
    win.on('move', later)
    win.on('close', () => {
      if (timer) clearTimeout(timer)
      remember()
      this.save()
    })

    guardPage(win, () => {
      const page = this.pages.get(win)
      return this.pageUrl(page ? pageQuery(randomUUID(), page.place) : query)
    })
    void win.loadURL(this.pageUrl(query)).catch(() => undefined)
    return win
  }

  /**
   * Opens the main window, or brings it back from the tray or the dock. `quiet`: nobody asked for
   * it, so what somebody types elsewhere must not end up in it.
   */
  showMain(options: { background?: boolean; quiet?: boolean } = {}): void {
    let win = this.mainWindow
    if (!win) {
      win = this.create('main')
      this.main = win
      win.on('close', (event) => {
        // Closing hides the window when Atrium keeps running; the renderer goes on working.
        if (!this.options.isQuitting() && this.options.keepRunning()) {
          event.preventDefault()
          win?.hide()
        }
      })
      win.on('closed', () => {
        if (this.main === win) this.main = null
        // Without a tray there is no way back to the main window, so closing it ends Atrium.
        if (!isMac && !this.options.isQuitting()) app.quit()
      })
      const shown = win
      win.once('ready-to-show', () => {
        if (options.background) return
        if (options.quiet) shown.showInactive()
        else shown.show()
      })
      return
    }
    if (win.isMinimized()) win.restore()
    void reveal(win)
  }

  /** The global shortcut: show Atrium, or put it away when it already has focus. */
  toggleMain(): void {
    const win = this.mainWindow
    if (win?.isVisible() && win.isFocused()) {
      if (this.options.keepRunning()) win.hide()
      else win.minimize()
      return
    }
    this.showMain()
  }

  /** Every window but the main one. */
  closeOthers(): void {
    this.toRestore = false
    for (const win of this.all()) if (win !== this.mainWindow) win.close()
  }

  /** The windows with a page of their own that were open last time. */
  private toRestore = true

  /** Brings those back, but never before the main window is there: that can start in the tray. */
  restorePages(): void {
    const bring = (): void => {
      if (!this.toRestore) return
      this.toRestore = false
      for (const { place, bounds } of this.state.pages ?? []) this.openPage(place, bounds, true)
    }
    const main = this.mainWindow
    if (main && !main.isVisible()) main.once('show', bring)
    else bring()
  }

  /** A new window with all of Atrium, that starts at this place. */
  openPage(raw: unknown, bounds = this.state.page, quiet = false): void {
    const place = parsePlace(raw)
    if (!place || this.pages.size >= MAX_PAGE_WINDOWS) return
    const win = this.create('page', pageQuery(randomUUID(), place), bounds)
    this.pages.set(win, { place, bounds })
    win.once('ready-to-show', () => (quiet ? win.showInactive() : win.show()))
    win.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      const page = this.pages.get(win)
      const now = isMainFrame ? placeOf(url) : null
      if (page && now) page.place = now
    })
    // Closed by a person: gone. When Atrium itself quits they come back at the next start.
    win.on('close', () => {
      if (this.options.isQuitting()) return
      this.pages.delete(win)
      this.save()
    })
    win.on('closed', () => {
      if (!this.options.isQuitting()) this.pages.delete(win)
    })
    this.save()
  }

  /** One window per conversation; asking again brings the existing window forward. */
  openChat(key: string, quiet = false): void {
    const existing = this.chats.get(key)
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore()
      existing.show()
      existing.focus()
      return
    }
    const win = this.create('chat', `chat=${encodeURIComponent(key)}`)
    this.chats.set(key, win)
    win.once('ready-to-show', () => (quiet ? win.showInactive() : win.show()))
    win.on('closed', () => {
      if (this.chats.get(key) === win) this.chats.delete(key)
    })
  }
}
