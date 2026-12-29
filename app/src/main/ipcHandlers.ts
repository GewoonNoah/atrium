import { join } from 'node:path'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  Notification,
  powerMonitor,
  screen,
  systemPreferences,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron'
import { isLanguage } from '../shared/languages'
import { IPC, type CoreConnection, type LoginWindowParams } from '../shared/ipc'
import type { AppIcon } from './appIcon'
import { aiChat, aiHear, aiModels, aiTranscribe, nameList } from './ai'
import { askClaude, claudeState } from './claude'
import { pageLocked } from './beside'
import { makeBackup, restoreBackup } from './backup'
import type { CoreSupervisor } from './core'
import type { DesktopSettingsStore } from './desktop'
import { mt, setLanguage } from './lang'
import { downloadGif, gifPreview, searchGifs } from './giphy'
import { setHandsfree } from './handsfree'
import { openLoginWindow } from './loginWindow'
import type { Mailto } from './mailto'
import { Notifications, parseNotification } from './notifications'
import type { ShareScreen } from './shareScreen'
import type { Shared } from './shared'
import { shareSecret } from './shareSecret'
import type { MailWeb } from './mailWeb'
import { showFile } from './inlineReader'
import { openFile } from './reader'
import { openEvent } from './calendar'
import { saveMedia } from './saveMedia'
import { t3Files, t3Installed, t3Open, t3Threads } from './t3code'
import { isSecretName, type Secrets } from './secrets'
import type { Speech } from './speech'
import { watchComputer } from './util/atComputer'
import { confirmationFor } from './util/confirmChange'
import { originForKey } from './util/keyOrigin'
import { parsePatch } from './util/settings'
import type { Updates } from './update'
import { isTrustedPage } from './util/urls'
import type { Whereabouts } from './whereAmI'
import type { Windows } from './windows'

export interface IpcDeps {
  core: CoreSupervisor
  windows: Windows
  icon: AppIcon
  desktop: DesktopSettingsStore
  secrets: Secrets
  speech: Speech
  updates: Updates
  mailWeb: MailWeb
  mailto: Mailto
  shared: Shared
  shareScreen: ShareScreen
  whereabouts: Whereabouts
  /** Origins whose pages may use the bridge: the app itself, or the dev server. */
  origins: string[]
}

/** Only the app's own top-level page may talk to the main process. */
function trusted(event: IpcMainEvent | IpcMainInvokeEvent, origins: string[]): boolean {
  const frame = event.senderFrame
  return !!frame && frame === event.sender.mainFrame && isTrustedPage(frame.url, origins)
}

const isString = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max

function readyConnection(core: CoreSupervisor): CoreConnection | null {
  const status = core.getStatus()
  return status.state === 'ready' ? status.connection : null
}

function isLoginParams(value: unknown): value is LoginWindowParams {
  const v = value as Partial<LoginWindowParams> | null
  return (
    !!v &&
    typeof v === 'object' &&
    isString(v.url, 4096) &&
    (v.userAgent === undefined || isString(v.userAgent, 1024)) &&
    (v.waitForUrlPattern === undefined || isString(v.waitForUrlPattern, 2048)) &&
    (v.extractJs === undefined || isString(v.extractJs, 20_000)) &&
    Array.isArray(v.fields) &&
    v.fields.length <= 50 &&
    v.fields.every(
      (f) =>
        !!f &&
        isString(f.id, 200) &&
        typeof f.required === 'boolean' &&
        Array.isArray(f.sources) &&
        f.sources.length <= 20 &&
        f.sources.every((s) => !!s && isString(s.type, 40) && isString(s.name, 500)),
    )
  )
}

/** A minimized window can still report focus on Windows, so look at more than that. */
function isInFront(win: BrowserWindow | null): boolean {
  return !!win && win.isFocused() && win.isVisible() && !win.isMinimized()
}

export function registerIpc(deps: IpcDeps): void {
  const { core, windows, desktop, secrets, speech, updates, mailWeb, mailto, shared, origins } =
    deps

  function handle<A extends unknown[], R>(
    channel: string,
    fn: (event: IpcMainInvokeEvent, ...args: A) => R,
  ): void {
    ipcMain.handle(channel, (event, ...args) => {
      if (!trusted(event, origins)) throw new Error('Untrusted sender')
      return fn(event, ...(args as A))
    })
  }

  function listen<A extends unknown[]>(
    channel: string,
    fn: (event: IpcMainEvent, ...args: A) => void,
  ): void {
    ipcMain.on(channel, (event, ...args) => {
      if (trusted(event, origins)) fn(event, ...(args as A))
    })
  }

  const senderWindow = (event: IpcMainEvent | IpcMainInvokeEvent): BrowserWindow | null =>
    BrowserWindow.fromWebContents(event.sender)

  handle(IPC.getConnection, () => core.connection())
  handle(IPC.getAppVersion, () => app.getVersion())
  handle(IPC.restartCore, () => core.restart())
  handle(IPC.shareSources, (_event, pictures: unknown) =>
    deps.shareScreen.sources(pictures === true),
  )
  handle(IPC.chooseShare, (_event, id: unknown) => {
    if (!isString(id, 200)) throw new Error('Invalid screen')
    deps.shareScreen.choose(id)
  })
  handle(IPC.whereAmI, (event) => deps.whereabouts.find(senderWindow(event)))
  handle(IPC.openLoginWindow, (event, params: unknown) => {
    if (!isLoginParams(params)) throw new Error('Invalid sign-in request')
    return openLoginWindow(params, senderWindow(event))
  })

  listen(IPC.setBadgeCount, (_event, count: unknown) => {
    app.setBadgeCount(Math.max(0, Math.min(99_999, Math.floor(Number(count) || 0))))
  })
  const atComputer = watchComputer(powerMonitor)
  handle(IPC.atComputer, (event) => atComputer(isInFront(senderWindow(event))))
  // Not every Linux desktop tells it.
  powerMonitor.on('lock-screen', () => windows.broadcast(IPC.computerLock, null))
  powerMonitor.on('suspend', () => windows.broadcast(IPC.computerLock, null))
  listen(IPC.setLocked, (event, on: unknown) =>
    pageLocked(
      event.sender.id,
      on === true,
      windows.all().map((win) => win.webContents.id),
    ),
  )
  const canTouchId = (): boolean =>
    process.platform === 'darwin' && systemPreferences.canPromptTouchID()
  handle(IPC.canTouchId, canTouchId)
  handle(
    IPC.askTouchId,
    () =>
      canTouchId() &&
      // macOS puts "Atrium is trying to" in front of it.
      systemPreferences.promptTouchID(mt('unlock your chats')).then(
        () => true,
        () => false,
      ),
  )
  listen(IPC.setBusy, (event, on: unknown) => windows.setBusy(event.sender.id, on === true))
  handle(IPC.inFront, (event) => isInFront(senderWindow(event)))
  handle(IPC.mouseHere, (event) => {
    const win = senderWindow(event)
    if (!win || !isInFront(win) || !atComputer(true)) return false
    const { x, y } = screen.getCursorScreenPoint()
    const at = win.getBounds()
    return x >= at.x && x < at.x + at.width && y >= at.y && y < at.y + at.height
  })
  listen(IPC.setTheme, (_event, mode: unknown) => {
    if (mode === 'system' || mode === 'light' || mode === 'dark') nativeTheme.themeSource = mode
  })
  listen(IPC.setWindowColors, (_event, colors: unknown) => windows.setColors(colors))
  listen(IPC.setAppIcon, (_event, pictures: unknown) => deps.icon.set(pictures))
  listen(IPC.setLanguage, (_event, language: unknown) => {
    if (isLanguage(language)) void setLanguage(language)
  })
  listen(IPC.openChatWindow, (_event, key: unknown) => {
    if (isString(key, 500) && key) windows.openChat(key)
  })
  listen(IPC.openPageWindow, (_event, place: unknown) => windows.openPage(place))
  listen(IPC.copyText, (_event, text: unknown) => {
    if (isString(text, 1000) && text) clipboard.writeText(text)
  })
  const notifications = new Notifications(join(app.getPath('userData'), 'notices'))
  app.on('will-quit', () => notifications.empty())
  listen(IPC.notify, (event, raw: unknown) => {
    const p = parseNotification(raw)
    // The page only asks for one when nobody is busy in Atrium (lib/front.ts). Its window can still be
    // the one in front then, while somebody works on another screen.
    if (!p || !Notification.isSupported()) return
    notifications.show(p, () => {
      windows.showMain()
      windows.mainWindow?.webContents.send(IPC.notificationClick, p.chatId)
    })
    // On a Mac this makes the icon in the Dock bounce, for every message. The badge is enough there.
    if (process.platform !== 'darwin') senderWindow(event)?.flashFrame(true)
  })
  listen(IPC.clearNotification, (_event, tag: unknown) => {
    if (isString(tag, 500)) notifications.clear(tag)
  })

  handle(IPC.getDesktopSettings, () => desktop.view())
  handle(IPC.retryProxy, () => desktop.retryProxy())
  handle(IPC.setDesktopSettings, async (event, raw: unknown) => {
    const patch = parsePatch(raw)
    if (!('error' in patch)) {
      const needed = confirmationFor(desktop.view(), patch)
      if (needed) {
        const options = {
          type: 'question' as const,
          title: mt('Confirm settings change'),
          message: mt('Change this setting?'),
          detail: needed.lines.map((l) => mt(l.text, l.value)).join('\n'),
          buttons: [mt('Cancel'), mt('Change')],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        }
        const owner = senderWindow(event)
        const { response } = owner
          ? await dialog.showMessageBox(owner, options)
          : await dialog.showMessageBox(options)
        if (response !== 1) throw new Error('The change was cancelled.')
      }
    }
    return desktop.update(raw)
  })

  handle(IPC.hasSecret, (_event, name: unknown) => {
    if (!isSecretName(name)) throw new Error('Unknown key')
    return secrets.has(name)
  })
  handle(IPC.setSecret, (_event, name: unknown, value: unknown, address: unknown) => {
    if (!isSecretName(name) || typeof value !== 'string') throw new Error('Invalid key')
    if (name !== 'ai' || !value.trim()) return secrets.set(name, value)
    const bound = originForKey(address)
    if ('error' in bound) throw new Error(bound.error)
    return secrets.set(name, value, bound.origin)
  })

  handle(IPC.shareSecret, (_event, name: unknown, address: unknown) => {
    if (!isSecretName(name)) throw new Error('Unknown key')
    return shareSecret(secrets, name, address, readyConnection(core))
  })

  handle(IPC.aiChat, (_event, params: unknown) =>
    aiChat(secrets, params as Parameters<typeof aiChat>[1]),
  )
  handle(IPC.aiModels, (_event, baseUrl: unknown) => aiModels(baseUrl))
  handle(IPC.aiClaude, (_event, params: unknown) =>
    askClaude(params as Parameters<typeof askClaude>[0]),
  )
  handle(IPC.claudeState, (_event, fresh: unknown, folder: unknown) =>
    claudeState(fresh === true, folder),
  )
  handle(IPC.aiTranscribe, (_event, params: unknown) =>
    aiTranscribe(secrets, params as Parameters<typeof aiTranscribe>[1], readyConnection(core)),
  )
  handle(IPC.getSpeechState, () => speech.getState())
  handle(IPC.downloadSpeech, () => speech.download())
  handle(IPC.removeSpeech, () => speech.remove())
  handle(
    IPC.transcribeHere,
    (event, samples: unknown, id: unknown, latin: unknown, names: unknown) =>
      speech.transcribe(
        samples,
        (sofar) => {
          if (isString(id, 100) && !event.sender.isDestroyed()) {
            event.sender.send(IPC.speechSofar, id, sofar)
          }
        },
        latin === true,
        nameList(names),
      ),
  )
  handle(IPC.aiHear, (_event, params: unknown) =>
    aiHear(secrets, params as Parameters<typeof aiHear>[1]),
  )
  handle(IPC.setHandsfree, (event, on: unknown) => setHandsfree(event.sender, on === true))
  handle(IPC.searchGifs, (_event, query: unknown) => searchGifs(secrets, query))
  handle(IPC.gifPreview, (_event, from: unknown) => gifPreview(from))
  handle(IPC.downloadGif, (_event, id: unknown, video: unknown) => downloadGif(secrets, id, video))
  handle(IPC.saveMedia, (event, files: unknown) =>
    saveMedia(files, readyConnection(core), senderWindow(event)),
  )
  handle(IPC.openFile, (_event, file: unknown) => openFile(file, readyConnection(core)))
  handle(IPC.showFile, (_event, file: unknown) => showFile(file, readyConnection(core)))
  handle(IPC.openEvent, (_event, event: unknown) => openEvent(event))
  handle(IPC.t3Installed, () => t3Installed())
  handle(IPC.t3Threads, () => t3Threads())
  handle(IPC.t3Files, (_event, files: unknown) => t3Files(files, readyConnection(core)))
  handle(IPC.t3Open, (_event, prompt: unknown, thread: unknown) => t3Open(prompt, thread))
  handle(IPC.makeBackup, (event, params: unknown) =>
    makeBackup(params, readyConnection(core), senderWindow(event)),
  )
  handle(IPC.restoreBackup, (event, password: unknown) =>
    restoreBackup(password, readyConnection(core), senderWindow(event), () => core.restart()),
  )
  // None of these takes an argument: the page cannot name a version, address or file.
  handle(IPC.getUpdateState, () => updates.getState())
  handle(IPC.checkForUpdate, () => updates.check())
  handle(IPC.installUpdate, () => updates.installNow())
  handle(IPC.openUpdateDownload, () => updates.openDownload())

  // Which mailboxes there are and their jobs belong to the main window. MailWeb checks every
  // argument itself.
  const fromMain = (event: IpcMainEvent | IpcMainInvokeEvent): boolean =>
    event.sender === windows.mainWindow?.webContents
  const handleMain = <A extends unknown[], R>(channel: string, fn: (...args: A) => R): void =>
    handle(channel, (event, ...args: A) => {
      if (!fromMain(event)) throw new Error('Untrusted sender')
      return fn(...args)
    })
  const listenMain = <A extends unknown[]>(channel: string, fn: (...args: A) => void): void =>
    listen(channel, (event, ...args: A) => {
      if (fromMain(event)) fn(...args)
    })
  // Their pages also show in another window with all of Atrium, but not in one for a chat.
  const handleWhole = <A extends unknown[], R>(channel: string, fn: (...args: A) => R): void =>
    handle(channel, (event, ...args: A) => {
      if (!windows.wholeOf(event.sender)) throw new Error('Untrusted sender')
      return fn(...args)
    })
  const listenWhole = <A extends unknown[]>(
    channel: string,
    fn: (win: BrowserWindow, ...args: A) => void,
  ): void =>
    listen(channel, (event, ...args: A) => {
      const win = windows.wholeOf(event.sender)
      if (win) fn(win, ...args)
    })
  handleMain(IPC.setSample, (on: unknown) => {
    // Their chats are gone in a moment.
    windows.closeOthers()
    return core.setSample(on === true)
  })
  handleMain(IPC.mailWebSync, async (boxes: unknown, settings: unknown) => {
    // A mailbox that is not in the list loses its sign-in, and the made-up ones are not real.
    if (!core.sample) await mailWeb.sync(boxes, settings)
  })
  listenWhole(IPC.mailWebShow, (win, id: unknown, bounds: unknown) => mailWeb.show(id, bounds, win))
  listenWhole(IPC.mailWebSoon, (_win, id: unknown) => mailWeb.soon(id))
  listenWhole(IPC.mailWebHide, (win) => mailWeb.hide(win))
  listenWhole(IPC.mailWebAction, (_win, id: unknown, action: unknown) => mailWeb.action(id, action))
  listenWhole(
    IPC.mailWebOpen,
    (_win, id: unknown, key: unknown, folder: unknown, subject: unknown, answer: unknown) =>
      mailWeb.open(id, key, folder, subject, answer),
  )
  listenMain(IPC.mailWebCheck, () => mailWeb.checkNow())
  handleWhole(IPC.mailWebStates, () => mailWeb.allStates())
  handleWhole(IPC.mailWebLogins, (id: unknown, address: unknown) => mailWeb.logins(id, address))
  handleWhole(IPC.mailWebSignIn, (id: unknown, ref: unknown) => mailWeb.signInWith(id, ref))
  handleWhole(IPC.mailWebFolder, (id: unknown, key: unknown, change: unknown) =>
    mailWeb.openFolder(id, key, change),
  )
  handleWhole(IPC.mailWebSignOut, (id: unknown) => mailWeb.signOut(id))
  handleMain(IPC.mailWebRun, (job: unknown) => mailWeb.run(job))
  handleWhole(IPC.mailtoDefault, (choose: unknown) => mailto.asDefault(choose === true))
  listen(IPC.mailto, (event) => {
    if (fromMain(event)) mailto.listens(event.sender)
  })
  listen(IPC.shared, (event) => {
    if (fromMain(event)) shared.listens(event.sender)
  })

  core.onStatus((status) => windows.broadcast(IPC.coreStatus, status))
  nativeTheme.on('updated', () => windows.updateChrome())
}
