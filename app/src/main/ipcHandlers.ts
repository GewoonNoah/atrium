import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  Notification,
  powerMonitor,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron'
import { isLanguage } from '../shared/languages'
import { IPC, type CoreConnection, type LoginWindowParams } from '../shared/ipc'
import { aiChat, aiHear, aiTranscribe } from './ai'
import { makeBackup, restoreBackup } from './backup'
import type { CoreSupervisor } from './core'
import type { DesktopSettingsStore } from './desktop'
import { mt, setLanguage } from './lang'
import { downloadGif, searchGifs } from './giphy'
import { setHandsfree } from './handsfree'
import { openLoginWindow } from './loginWindow'
import type { Mailto } from './mailto'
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
import { truncate } from './util/text'
import { isTrustedPage } from './util/urls'
import type { Windows } from './windows'

export interface IpcDeps {
  core: CoreSupervisor
  windows: Windows
  desktop: DesktopSettingsStore
  secrets: Secrets
  speech: Speech
  updates: Updates
  mailWeb: MailWeb
  mailto: Mailto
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
  const { core, windows, desktop, secrets, speech, updates, mailWeb, mailto, origins } = deps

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
  handle(IPC.openLoginWindow, (event, params: unknown) => {
    if (!isLoginParams(params)) throw new Error('Invalid sign-in request')
    return openLoginWindow(params, senderWindow(event))
  })

  listen(IPC.setBadgeCount, (_event, count: unknown) => {
    app.setBadgeCount(Math.max(0, Math.min(99_999, Math.floor(Number(count) || 0))))
  })
  const atComputer = watchComputer(powerMonitor)
  handle(IPC.atComputer, (event) => atComputer(isInFront(senderWindow(event))))
  listen(IPC.setTheme, (_event, mode: unknown) => {
    if (mode === 'system' || mode === 'light' || mode === 'dark') nativeTheme.themeSource = mode
  })
  listen(IPC.setLanguage, (_event, language: unknown) => {
    if (isLanguage(language)) void setLanguage(language)
  })
  listen(IPC.openChatWindow, (_event, key: unknown) => {
    if (isString(key, 500) && key) windows.openChat(key)
  })
  listen(IPC.copyText, (_event, text: unknown) => {
    if (isString(text, 1000) && text) clipboard.writeText(text)
  })
  listen(IPC.notify, (event, payload: unknown) => {
    const p = payload as { title?: unknown; body?: unknown; chatId?: unknown } | null
    if (!p || !isString(p.title, 2000) || !isString(p.body, 5000) || !isString(p.chatId, 500))
      return
    if (!Notification.isSupported() || isInFront(senderWindow(event))) return
    const chatId = p.chatId
    // The renderer plays its own sound.
    const notification = new Notification({
      title: truncate(p.title, 120),
      body: truncate(p.body, 400),
      silent: true,
    })
    notification.on('click', () => {
      windows.showMain()
      windows.mainWindow?.webContents.send(IPC.notificationClick, chatId)
    })
    notification.show()
    senderWindow(event)?.flashFrame(true)
  })

  handle(IPC.getDesktopSettings, () => desktop.view())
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

  handle(IPC.aiChat, (_event, params: unknown) =>
    aiChat(secrets, params as Parameters<typeof aiChat>[1]),
  )
  handle(IPC.aiTranscribe, (_event, params: unknown) =>
    aiTranscribe(secrets, params as Parameters<typeof aiTranscribe>[1], readyConnection(core)),
  )
  handle(IPC.getSpeechState, () => speech.getState())
  handle(IPC.downloadSpeech, () => speech.download())
  handle(IPC.removeSpeech, () => speech.remove())
  handle(IPC.transcribeHere, (event, samples: unknown, id: unknown, latin: unknown) =>
    speech.transcribe(
      samples,
      (sofar) => {
        if (isString(id, 100) && !event.sender.isDestroyed()) {
          event.sender.send(IPC.speechSofar, id, sofar)
        }
      },
      latin === true,
    ),
  )
  handle(IPC.aiHear, (_event, params: unknown) =>
    aiHear(secrets, params as Parameters<typeof aiHear>[1]),
  )
  handle(IPC.setHandsfree, (event, on: unknown) => setHandsfree(event.sender, on === true))
  handle(IPC.searchGifs, (_event, query: unknown) => searchGifs(secrets, query))
  handle(IPC.downloadGif, (_event, id: unknown) => downloadGif(secrets, id))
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

  // The mailboxes are part of the main window; MailWeb checks every argument itself.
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
  handleMain(IPC.setSample, (on: unknown) => {
    // Their chats are gone in a moment.
    windows.closeChats()
    return core.setSample(on === true)
  })
  handleMain(IPC.mailWebSync, async (boxes: unknown, settings: unknown) => {
    // A mailbox that is not in the list loses its sign-in, and the made-up ones are not real.
    if (!core.sample) await mailWeb.sync(boxes, settings)
  })
  listenMain(IPC.mailWebShow, (id: unknown, bounds: unknown) => mailWeb.show(id, bounds))
  listenMain(IPC.mailWebSoon, (id: unknown) => mailWeb.soon(id))
  listenMain(IPC.mailWebHide, () => mailWeb.hide())
  listenMain(IPC.mailWebAction, (id: unknown, action: unknown) => mailWeb.action(id, action))
  listenMain(
    IPC.mailWebOpen,
    (id: unknown, key: unknown, folder: unknown, subject: unknown, answer: unknown) =>
      mailWeb.open(id, key, folder, subject, answer),
  )
  listenMain(IPC.mailWebCheck, () => mailWeb.checkNow())
  handleMain(IPC.mailWebLogins, (id: unknown, address: unknown) => mailWeb.logins(id, address))
  handleMain(IPC.mailWebSignIn, (id: unknown, ref: unknown) => mailWeb.signInWith(id, ref))
  handleMain(IPC.mailWebFolder, (id: unknown, key: unknown, change: unknown) =>
    mailWeb.openFolder(id, key, change),
  )
  handleMain(IPC.mailWebSignOut, (id: unknown) => mailWeb.signOut(id))
  handleMain(IPC.mailWebRun, (job: unknown) => mailWeb.run(job))
  handleMain(IPC.mailtoDefault, (choose: unknown) => mailto.asDefault(choose === true))
  listen(IPC.mailto, (event) => {
    if (fromMain(event)) mailto.listens(event.sender)
  })

  core.onStatus((status) => windows.broadcast(IPC.coreStatus, status))
  nativeTheme.on('updated', () => windows.updateChrome())
}
