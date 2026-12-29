import { join } from 'node:path'
import { Notification, app, globalShortcut, powerMonitor } from 'electron'
import { IPC } from '../shared/ipc'
import { AppIcon } from './appIcon'
import { stopClaude } from './claude'
import { CoreSupervisor } from './core'
import { coreKey } from './coreKey'
import { DesktopSettingsStore } from './desktop'
import { registerIpc } from './ipcHandlers'
import { mt, onLanguage } from './lang'
import { addToMenu } from './linuxMenu'
import { keepHelpersUntilQuit, onSessionStop } from './linuxSession'
import { Mailto } from './mailto'
import { MailWeb } from './mailWeb'
import { installMenu } from './menu'
import { proxyLogin } from './proxy'
import { serveReader } from './inlineReader'
import { APP_ORIGIN, registerAppScheme, serveApp } from './protocol'
import { Secrets } from './secrets'
import { hardenDefaultSession } from './security'
import { ShareScreen } from './shareScreen'
import { Shared } from './shared'
import { SnapchatHost } from './snapchat/host'
import { TrayIcon } from './tray'
import { Speech } from './speech'
import { Updates, comesBack, installerBusyNow } from './update'
import { watchAway } from './util/away'
import { passwordStore } from './util/linux'
import { clearStaleLock } from './util/staleLock'
import { Whereabouts } from './whereAmI'
import { Windows } from './windows'

const devUrl = (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) || null
const devOrigin = devUrl ? new URL(devUrl).origin : null
const isMac = process.platform === 'darwin'
const startedHidden = process.argv.includes('--hidden')

// On Windows Chromium works out which windows other windows cover, and can leave a window that was
// minimized and restored marked as hidden: no frames, an old picture. Measured: still hidden after
// 24 s. Atrium keeps running without that calculation; a window that is really hidden still stops
// painting.
if (process.platform === 'win32')
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')

// Only macOS itself may say where the computer is. Chromium would else also ask Google.
if (isMac)
  app.commandLine.appendSwitch(
    'enable-features',
    'LocationProviderManager:LocationProviderManagerMode/PlatformOnly',
  )

// Chromium has six requests at once to one address. Photos and videos that come from another Atrium
// (docs/web.md) can keep those busy for seconds, and a message that is sent then waits for one of
// them. The core decides itself how many photos load at once.
app.commandLine.appendSwitch('ignore-connections-limit', '127.0.0.1')

if (process.platform === 'linux') {
  const store = passwordStore(process.env, process.argv)
  if (store) app.commandLine.appendSwitch('password-store', store)
  clearStaleLock(app.getPath('userData'), process.execPath)
}

let quitting = false
/** The computer is shutting down or the person logs out: no time for anything but closing. */
let sessionStops = false

const core: CoreSupervisor = new CoreSupervisor(
  app.getPath('userData'),
  devOrigin,
  // The keyring was unlocked after the core started: start it again with the key.
  coreKey(() => {
    if (!quitting) void core.restart()
  }),
)
const tray = new TrayIcon(() => windows.showMain())
const icon = new AppIcon(tray)
const desktop = new DesktopSettingsStore({
  setTray: (on) => {
    if (on) tray.show()
    else {
      tray.hide()
      // Without a tray the main window is the only way in: do not leave it hidden.
      if (windows.mainWindow && !windows.mainWindow.isVisible()) windows.showMain()
    }
  },
  toggleWindow: () => windows.toggleMain(),
  setCoreEnv: (env) => {
    core.setEnv(env)
    // It follows the proxy, and so do the web mailboxes.
    mailWeb.proxyChanged()
  },
  restartCore: () => void core.restart(),
  setAutoUpdate: (on) => updates.setAuto(on),
  setBetaUpdates: (on) => updates.setBeta(on),
  setHideFromCapture: (on) => windows.hideFromCapture(on),
})
const windows = new Windows({
  devUrl,
  stateFile: join(app.getPath('userData'), 'window-state.json'),
  keepRunning: () => isMac || desktop.tray,
  isQuitting: () => quitting,
  onSessionEnd: () => {
    quitting = true
  },
})

/** Null until the app is ready, and on a desktop that does not tell. */
let nobodyThere: () => boolean | null = () => null

const updates = new Updates({
  core,
  changed: (state) => windows.broadcast(IPC.updateState, state),
  // On a desktop that does not tell, only out of the tray and back into it.
  unnoticed: () =>
    !quitting && !windows.isBusy && (nobodyThere() ?? (desktop.tray && !windows.inSight)),
  shows: () => ({ hidden: !windows.mainInSight, chats: windows.openChats }),
})

const speech = new Speech(join(app.getPath('userData'), 'speech'), (state) =>
  windows.broadcast(IPC.speechState, state),
)

const mailWeb = new MailWeb({
  mainWindow: () => windows.mainWindow,
  changed: (state) => {
    windows.broadcast(IPC.mailWebState, state, windows.whole())
  },
  recent: (list) => {
    const contents = windows.mainWindow?.webContents
    if (contents && !contents.isCrashed()) contents.send(IPC.mailWebRecent, list)
  },
  photos: (list) => {
    const contents = windows.mainWindow?.webContents
    if (contents && !contents.isCrashed()) contents.send(IPC.mailWebPhotos, list)
  },
})
const mailto = new Mailto(() => windows.showMain())
const shared = new Shared(() => windows.showMain())
const snapchat = new SnapchatHost(core, () => windows.mainWindow)

registerAppScheme()

if (installerBusyNow()) {
  // The old version, started while the installer replaces it: say so and leave at once, so its
  // files are free for the installer. No lock, so the new version can start in the meantime.
  void app.whenReady().then(() => {
    app.setAppUserModelId('chat.atrium.app')
    new Notification({
      title: mt('Atrium is being updated'),
      body: mt('It opens by itself when the update is done.'),
    }).show()
    setTimeout(() => app.quit(), 1_000)
  })
} else if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  mailto.start()
  shared.start()
  app.on('second-instance', (_event, argv) => {
    windows.showMain()
    mailto.openFrom(argv)
    shared.openFrom(argv)
  })
  // A proxy that asks for a login gets the stored one, and nobody else does.
  app.on('login', (event, _contents, _request, authInfo, callback) => {
    const login = proxyLogin(authInfo)
    if (!login) return
    event.preventDefault()
    callback(login.user, login.password)
  })
  void app.whenReady().then(async () => {
    app.setAppUserModelId('chat.atrium.app')
    onSessionStop(() => {
      sessionStops = true
      app.quit()
    })
    const origins = [APP_ORIGIN, ...(devOrigin ? [devOrigin] : [])]
    const whereabouts = new Whereabouts()
    hardenDefaultSession(!!devOrigin, origins, whereabouts.allowed)
    const shareScreen = new ShareScreen(origins)
    shareScreen.start()
    serveApp(join(__dirname, '../renderer'), serveReader)
    registerIpc({
      core,
      windows,
      icon,
      desktop,
      secrets: new Secrets(),
      speech,
      updates,
      mailWeb,
      mailto,
      shared,
      shareScreen,
      whereabouts,
      origins,
    })
    const menu = (): void => installMenu(() => windows.mainWindow, !!devOrigin)
    menu()
    onLanguage(menu)
    // The proxy must be known before the core starts. The core and the window then start side by
    // side; the rest of the settings can wait for them.
    await Promise.all([windows.loadState(), desktop.load(), icon.load()])
    core.start()
    const back = comesBack()
    windows.showMain({
      background: (startedHidden || !!back?.hidden) && desktop.tray,
      quiet: !!back,
    })
    windows.restorePages()
    for (const key of back?.chats ?? []) windows.openChat(key, true)
    nobodyThere = watchAway(() => powerMonitor.getSystemIdleTime(), process.env)
    void snapchat.run()
    void keepHelpersUntilQuit()
    app.on('activate', () => windows.showMain())
    await desktop.apply()
    await addToMenu(icon.file).catch((error: unknown) => console.warn('No menu entry:', error))
    icon.refresh()
  })
  app.on('window-all-closed', () => {
    if (!isMac && !desktop.tray) app.quit()
  })
  app.on('before-quit', (event) => {
    quitting = true
    // An update removes the old version first, so a shutdown halfway would leave none.
    if (!sessionStops && updates.installsOnQuit()) {
      // A downloaded update goes in now; it stops the core first and then quits again.
      event.preventDefault()
      void updates.installOnQuit()
      return
    }
    snapchat.stop()
    speech.stop()
    stopClaude()
    void core.stop()
  })
  app.on('will-quit', () => globalShortcut.unregisterAll())
}
