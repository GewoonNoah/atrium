import { contextBridge, ipcRenderer, webFrame, type IpcRendererEvent } from 'electron'
import type { Language } from '../shared/languages'
import {
  IPC,
  NO_TITLE_BAR,
  type AtriumBridge,
  type CoreStatus,
  type LoginWindowParams,
  type MailWebPhotos,
  type MailWebRecent,
  type MailWebState,
  type NotifyPayload,
  type SharedFiles,
  type SpeechState,
  type ThemeMode,
  type UpdateState,
} from '../shared/ipc'

function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, value: T): void => listener(value)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const bridge: AtriumBridge = {
  platform: process.platform,
  titleBar: !process.argv.includes(NO_TITLE_BAR),
  getAppVersion: () => ipcRenderer.invoke(IPC.getAppVersion),
  getConnection: () => ipcRenderer.invoke(IPC.getConnection),
  restartCore: () => ipcRenderer.invoke(IPC.restartCore),
  setSample: (on) => ipcRenderer.invoke(IPC.setSample, on),
  onCoreStatus: (listener) => subscribe<CoreStatus>(IPC.coreStatus, listener),
  openLoginWindow: (params: LoginWindowParams) => ipcRenderer.invoke(IPC.openLoginWindow, params),
  setBadgeCount: (count: number) => ipcRenderer.send(IPC.setBadgeCount, count),
  shareSources: (pictures) => ipcRenderer.invoke(IPC.shareSources, pictures),
  chooseShare: (id) => ipcRenderer.invoke(IPC.chooseShare, id),
  whereAmI: () => ipcRenderer.invoke(IPC.whereAmI),
  atComputer: () => ipcRenderer.invoke(IPC.atComputer),
  onComputerLock: (listener) => subscribe<void>(IPC.computerLock, listener),
  setLocked: (on) => ipcRenderer.send(IPC.setLocked, on),
  setBusy: (on) => ipcRenderer.send(IPC.setBusy, on),
  canTouchId: () => ipcRenderer.invoke(IPC.canTouchId),
  askTouchId: () => ipcRenderer.invoke(IPC.askTouchId),
  inFront: () => ipcRenderer.invoke(IPC.inFront),
  mouseHere: () => ipcRenderer.invoke(IPC.mouseHere),
  setTheme: (mode: ThemeMode) => ipcRenderer.send(IPC.setTheme, mode),
  setWindowColors: (colors) => ipcRenderer.send(IPC.setWindowColors, colors),
  setAppIcon: (pictures) => ipcRenderer.send(IPC.setAppIcon, pictures),
  setLanguage: (language: Language) => ipcRenderer.send(IPC.setLanguage, language),
  notify: (payload: NotifyPayload) => ipcRenderer.send(IPC.notify, payload),
  clearNotification: (tag: string) => ipcRenderer.send(IPC.clearNotification, tag),
  copyText: (text: string) => ipcRenderer.send(IPC.copyText, text),
  onNotificationClick: (listener) => subscribe<string>(IPC.notificationClick, listener),
  setZoom: (factor) => webFrame.setZoomFactor(factor),
  openChatWindow: (key) => ipcRenderer.send(IPC.openChatWindow, key),
  openPageWindow: (place) => ipcRenderer.send(IPC.openPageWindow, place),
  getDesktopSettings: () => ipcRenderer.invoke(IPC.getDesktopSettings),
  retryProxy: () => ipcRenderer.invoke(IPC.retryProxy),
  setDesktopSettings: (patch) => ipcRenderer.invoke(IPC.setDesktopSettings, patch),
  hasSecret: (name) => ipcRenderer.invoke(IPC.hasSecret, name),
  setSecret: (name, value, address) => ipcRenderer.invoke(IPC.setSecret, name, value, address),
  shareSecret: (name, address) => ipcRenderer.invoke(IPC.shareSecret, name, address),
  aiChat: (params) => ipcRenderer.invoke(IPC.aiChat, params),
  aiModels: (baseUrl) => ipcRenderer.invoke(IPC.aiModels, baseUrl),
  aiClaude: (params) => ipcRenderer.invoke(IPC.aiClaude, params),
  claudeState: (fresh, folder) => ipcRenderer.invoke(IPC.claudeState, fresh, folder),
  aiTranscribe: (params) => ipcRenderer.invoke(IPC.aiTranscribe, params),
  getSpeechState: () => ipcRenderer.invoke(IPC.getSpeechState),
  onSpeechState: (listener) => subscribe<SpeechState>(IPC.speechState, listener),
  downloadSpeech: () => ipcRenderer.invoke(IPC.downloadSpeech),
  removeSpeech: () => ipcRenderer.invoke(IPC.removeSpeech),
  transcribeHere: async (samples, heard, latin, names) => {
    const id = crypto.randomUUID()
    const listen = (_event: IpcRendererEvent, of: string, sofar: string): void => {
      if (of === id) heard?.(sofar)
    }
    ipcRenderer.on(IPC.speechSofar, listen)
    try {
      return await ipcRenderer.invoke(IPC.transcribeHere, samples, id, latin, names)
    } finally {
      ipcRenderer.removeListener(IPC.speechSofar, listen)
    }
  },
  aiHear: (params) => ipcRenderer.invoke(IPC.aiHear, params),
  setHandsfree: (on) => ipcRenderer.invoke(IPC.setHandsfree, on),
  onTalk: (listener) => subscribe<void>(IPC.talk, listener),
  searchGifs: (query) => ipcRenderer.invoke(IPC.searchGifs, query),
  gifPreview: (from) => ipcRenderer.invoke(IPC.gifPreview, from),
  downloadGif: (id, video) => ipcRenderer.invoke(IPC.downloadGif, id, video),
  saveMedia: (files) => ipcRenderer.invoke(IPC.saveMedia, files),
  openFile: (file) => ipcRenderer.invoke(IPC.openFile, file),
  showFile: (file) => ipcRenderer.invoke(IPC.showFile, file),
  onLeaveFile: (listener) => subscribe<void>(IPC.leaveFile, listener),
  openEvent: (event) => ipcRenderer.invoke(IPC.openEvent, event),
  t3Installed: () => ipcRenderer.invoke(IPC.t3Installed),
  t3Threads: () => ipcRenderer.invoke(IPC.t3Threads),
  t3Files: (files) => ipcRenderer.invoke(IPC.t3Files, files),
  t3Open: (prompt, thread) => ipcRenderer.invoke(IPC.t3Open, prompt, thread),
  makeBackup: (params) => ipcRenderer.invoke(IPC.makeBackup, params),
  restoreBackup: (password) => ipcRenderer.invoke(IPC.restoreBackup, password),
  getUpdateState: () => ipcRenderer.invoke(IPC.getUpdateState),
  onUpdateState: (listener) => subscribe<UpdateState>(IPC.updateState, listener),
  checkForUpdate: () => ipcRenderer.invoke(IPC.checkForUpdate),
  installUpdate: () => ipcRenderer.invoke(IPC.installUpdate),
  openUpdateDownload: () => ipcRenderer.invoke(IPC.openUpdateDownload),
  mailWebSync: (boxes, settings) => ipcRenderer.invoke(IPC.mailWebSync, boxes, settings),
  mailWebShow: (id, bounds) => ipcRenderer.send(IPC.mailWebShow, id, bounds),
  mailWebSoon: (id) => ipcRenderer.send(IPC.mailWebSoon, id),
  mailWebHide: () => ipcRenderer.send(IPC.mailWebHide),
  mailWebAction: (id, action) => ipcRenderer.send(IPC.mailWebAction, id, action),
  mailWebLogins: (id, address) => ipcRenderer.invoke(IPC.mailWebLogins, id, address),
  mailWebSignIn: (id, ref) => ipcRenderer.invoke(IPC.mailWebSignIn, id, ref),
  mailWebFolder: (id, key, change) => ipcRenderer.invoke(IPC.mailWebFolder, id, key, change),
  mailWebSignOut: (id) => ipcRenderer.invoke(IPC.mailWebSignOut, id),
  mailWebRun: (job) => ipcRenderer.invoke(IPC.mailWebRun, job),
  mailWebOpen: (id, key, folder, subject, answer) =>
    ipcRenderer.send(IPC.mailWebOpen, id, key, folder, subject, answer),
  mailWebCheck: () => ipcRenderer.send(IPC.mailWebCheck),
  onMailWebRecent: (listener) => subscribe<MailWebRecent>(IPC.mailWebRecent, listener),
  onMailWebPhotos: (listener) => subscribe<MailWebPhotos>(IPC.mailWebPhotos, listener),
  mailWebStates: () => ipcRenderer.invoke(IPC.mailWebStates),
  onMailWebState: (listener) => subscribe<MailWebState>(IPC.mailWebState, listener),
  onMailto: (listener) => {
    const stop = subscribe<string>(IPC.mailto, listener)
    // An address can be waiting from before the window was there.
    ipcRenderer.send(IPC.mailto)
    return stop
  },
  mailtoDefault: (choose) => ipcRenderer.invoke(IPC.mailtoDefault, choose),
  onShared: (listener) => {
    const stop = subscribe<SharedFiles>(IPC.shared, listener)
    // Files can be waiting from before the window was there.
    ipcRenderer.send(IPC.shared)
    return stop
  },
}

contextBridge.exposeInMainWorld('atrium', bridge)
