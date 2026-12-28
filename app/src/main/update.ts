/** Updating the app: which release, how it gets here and how it is installed. */
import { execFile, execFileSync } from 'node:child_process'
import {
  accessSync,
  constants,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { app, session, shell, type Session } from 'electron'
import type { AppUpdater, NsisUpdater } from 'electron-updater'
import { REPO_URL } from '../shared/repo'
import updateKeys from '../shared/updateKeys.json'
import type { UpdateState } from '../shared/ipc'
import type { CoreSupervisor } from './core'
import { downloadTo, userAgent, type DownloadOptions } from './download'
import { httpRequest } from './http'
import { writeJsonSync } from './jsonFile'
import { applyProxy, proxyLogin } from './proxy'
import {
  NOTE_FILE,
  installerBusy,
  listsProcess,
  readNote,
  type InstallingNote,
} from './util/installing'
import { detectInstall, type Install } from './util/installType'
import {
  cleanStaging,
  prepareBundle,
  swapBundle,
  type Staged,
  type SwapTools,
} from './util/macSwap'
import {
  pickUpdate,
  releaseInAddress,
  releasesInFeed,
  releasesPath,
  type PickedRelease,
} from './util/release'
import {
  MAX_DOWNLOAD_BYTES,
  fileHash,
  isAllowedDownload,
  isSigned,
  metadataName,
  refuseMetadata,
  sumFor,
  testFeed,
  testKeys,
} from './util/updateFiles'
import { COME_BACK_FILE, isBack, readComeBack, type ComeBack } from './util/comeBack'
import { UnclearAnswer, UpdateFlow } from './util/updateFlow'
import { githubRepo } from './util/urls'
import { DEV_FLAG } from './util/devFlags'

/** Large, and only needed when there is an update: not read at every start. */
const updaterLibrary = () => import('electron-updater')

const PARTITION = 'electron-updater'

const feed = testFeed(process.argv, process.env)
/** Empty until there is a key (docs/releases.md). Then nothing is installed without its signature. */
const keys: readonly string[] = feed ? testKeys(process.env) : updateKeys
/** All an update request says about this computer. */

/** A folder can be written when a file can really be made in it (Windows permissions lie). */
function writable(folder: string): boolean {
  try {
    accessSync(folder, constants.W_OK)
    rmSync(mkdtempSync(join(folder, '.atrium-probe-')), { recursive: true })
    return true
  } catch {
    return false
  }
}

/** The newest release that is newer than this version. Throws when GitHub cannot be asked. */
async function findRelease(betas: boolean): Promise<PickedRelease | null> {
  try {
    return await findInApi(betas)
  } catch (error) {
    // The website often still answers when the API does not: its hourly limit, a fault, a filter.
    return findOnSite(betas).catch((second: unknown) => {
      throw error instanceof UnclearAnswer ? error : second
    })
  }
}

async function findInApi(betas: boolean): Promise<PickedRelease | null> {
  const repo = githubRepo(REPO_URL)
  if (!repo) return null
  const base = feed ?? `https://api.github.com/repos/${repo.owner}/${repo.name}`
  const result = await httpRequest({
    url: `${base}${releasesPath(betas)}`,
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': userAgent() },
    timeoutMs: 10_000,
    maxBytes: 4 * 1024 * 1024,
  })
  // No stable release yet.
  if (result.status === 404) return null
  if (result.status !== 200) throw new UnclearAnswer(`GitHub answered ${result.status}`)
  return pickUpdate(JSON.parse(result.body.toString('utf8')), app.getVersion(), REPO_URL, betas)
}

/** The way around the API and its hourly limit (see releasesInFeed). */
async function findOnSite(betas: boolean): Promise<PickedRelease | null> {
  const site = feed ?? REPO_URL
  const result = await httpRequest({
    url: `${site}/releases.atom`,
    headers: { Accept: 'application/atom+xml', 'User-Agent': userAgent() },
    timeoutMs: 10_000,
    maxBytes: 4 * 1024 * 1024,
  })
  if (result.status !== 200) throw new UnclearAnswer(`GitHub answered ${result.status}`)
  const releases = releasesInFeed(result.body.toString('utf8'), REPO_URL)
  const picked = pickUpdate(releases, app.getVersion(), REPO_URL, betas)
  if (picked || betas) return picked
  // The feed only holds the last ten, so betas can push a stable release out of it. This page
  // sends the browser on to the newest stable one.
  const latest = await httpRequest({
    url: `${site}/releases/latest`,
    headers: { 'User-Agent': userAgent() },
    timeoutMs: 10_000,
    maxBytes: 4 * 1024 * 1024,
    reportRedirect: true,
  })
  if (latest.status !== 302) throw new UnclearAnswer(`GitHub answered ${latest.status}`)
  const tag = releaseInAddress(latest.headers.location ?? '', REPO_URL)
  return tag ? pickUpdate(tag, app.getVersion(), REPO_URL, betas) : null
}

const fileUrl = (release: PickedRelease, name: string): string =>
  `${feed ? `${feed}/download` : `${REPO_URL}/releases/download`}/${encodeURIComponent(release.tag)}/${name}`

/** The session of all update downloads: our release files and GitHub's storage, nothing else. */
async function downloadSession(): Promise<Session> {
  const ses = session.fromPartition(PARTITION, { cache: false })
  ses.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !isAllowedDownload(details.url, REPO_URL, feed) })
  })
  await applyProxy(ses)
  return ses
}

const download = async (url: string, options: DownloadOptions): Promise<string> =>
  downloadTo(await downloadSession(), url, options)

/** The checksums of a release, when they are signed for this version. */
async function checksums(release: PickedRelease): Promise<string> {
  const sums = await download(fileUrl(release, 'SHA256SUMS'), { limit: 64 * 1024 })
  if (!keys.length) return sums
  const signed =
    !release.assets || release.assets.has('SHA256SUMS.sig')
      ? await download(fileUrl(release, 'SHA256SUMS.sig'), { limit: 1024 })
      : ''
  if (!isSigned(sums, release.version, signed, keys)) {
    throw new Error('The update is not signed by the makers of Atrium.')
  }
  return sums
}

const notePath = (): string => join(app.getPath('userData'), NOTE_FILE)

/** Tells a copy started during the install to wait (see util/installing). Returns the note. */
function leaveNote(version: string, installer: string): string | null {
  const note: InstallingNote = { version, installer: basename(installer), at: Date.now() }
  try {
    writeFileSync(notePath(), JSON.stringify(note))
    return notePath()
  } catch {
    return null
  }
}

function installerRuns(installer: string): boolean {
  try {
    const output = execFileSync(
      'tasklist',
      ['/FI', `IMAGENAME eq ${installer}`, '/FO', 'CSV', '/NH'],
      {
        encoding: 'utf8',
        timeout: 5_000,
        windowsHide: true,
      },
    )
    return listsProcess(output, installer)
  } catch {
    return false
  }
}

/**
 * Windows only: whether the installer of an update is replacing this copy right now. When not,
 * the note of that install is removed. Synchronous, before the app takes its single instance
 * lock: the new version must be able to start while this copy is still leaving.
 */
export function installerBusyNow(): boolean {
  if (process.platform !== 'win32' || !app.isPackaged) return false
  let note: InstallingNote | null
  try {
    note = readNote(readFileSync(notePath(), 'utf8'))
  } catch {
    return false
  }
  const busy = installerBusy(note, app.getVersion(), Date.now(), installerRuns)
  if (!busy) rmSync(notePath(), { force: true })
  return busy
}

interface Installer {
  download(release: PickedRelease, progress: (percent: number) => void): Promise<void>
  /** Installs what was downloaded and quits the app. */
  install(restart: boolean): Promise<void>
  cleanUp(): Promise<void>
}

/** NSIS and AppImage: electron-updater, pointed at the files of the chosen release. */
class ElectronUpdaterInstaller implements Installer {
  private updater: AppUpdater | null = null
  private downloaded: { file: string; sha256: string; version: string } | null = null

  constructor(private readonly kind: 'nsis' | 'appimage') {}

  private async create(): Promise<AppUpdater> {
    if (this.updater) return this.updater
    const { AppImageUpdater, NsisUpdater } = await updaterLibrary()
    if (this.updater) return this.updater
    // Not electron-updater's own pick: it can mistake an AppImage for a .deb.
    const updater = this.kind === 'nsis' ? new NsisUpdater() : new AppImageUpdater()
    updater.logger = null
    updater.autoDownload = false
    // This app installs on quit itself, after the core has stopped.
    updater.autoInstallOnAppQuit = false
    updater.allowDowngrade = false
    updater.disableWebInstaller = true
    // electron-updater gives every install a random id and sends it along. Atrium does not.
    Object.assign(updater, {
      stagingUserIdPromise: { value: Promise.resolve('') },
      isUserWithinRollout: () => true,
      computeFinalHeaders: (headers: Record<string, string>) => {
        delete headers['x-user-staging-id']
        headers['User-Agent'] = userAgent()
        return headers
      },
    })
    updater.on('login', (authInfo, callback) => {
      const login = proxyLogin(authInfo)
      if (login) callback(login.user, login.password)
      else (callback as () => void)()
    })
    updater.on('error', () => undefined)
    this.updater = updater
    return updater
  }

  async download(release: PickedRelease, progress: (percent: number) => void): Promise<void> {
    if (release.assets && !release.assets.has(metadataName(process.platform))) {
      throw new Error('This release has no update information.')
    }
    await downloadSession()
    const updater = await this.create()
    this.downloaded = null
    updater.setFeedURL({
      provider: 'generic',
      url: fileUrl(release, '').replace(/\/$/, ''),
      // GitHub's storage answers one range at a time.
      useMultipleRangeRequest: false,
    })
    const result = await updater.checkForUpdates()
    if (!result?.isUpdateAvailable) throw new Error('The release offers no newer version.')
    const refused = refuseMetadata(result.updateInfo, release.version)
    if (refused) throw new Error(refused)
    // Before the download: without a good signature there is nothing to fetch.
    const sums = await checksums(release)

    const { CancellationToken } = await updaterLibrary()
    const token = new CancellationToken()
    const onProgress = (info: { percent: number; transferred: number }): void => {
      if (info.transferred > MAX_DOWNLOAD_BYTES) token.cancel()
      else progress(info.percent)
    }
    let file = ''
    const onDone = (event: { downloadedFile: string }): void => {
      file = event.downloadedFile
    }
    updater.on('download-progress', onProgress)
    updater.on('update-downloaded', onDone)
    try {
      await updater.downloadUpdate(token)
    } finally {
      updater.removeListener('download-progress', onProgress)
      updater.removeListener('update-downloaded', onDone)
    }
    const wanted = result.updateInfo.files.find((f) => file.endsWith(f.url))
    if (!file || !wanted) throw new Error('Nothing was downloaded.')
    const sha256 = sumFor(sums, wanted.url)
    if (!sha256) throw new Error('The release lists no checksum for this file.')
    if ((await fileHash(file, 'sha256', 'hex')) !== sha256) {
      await rm(file, { force: true })
      throw new Error('The download is damaged: its checksum does not match.')
    }
    this.downloaded = { file, sha256, version: release.version }
  }

  async install(restart: boolean): Promise<void> {
    const updater = this.updater
    const downloaded = this.downloaded
    if (!updater || !downloaded) throw new Error('Nothing to install.')
    // The file waited on disk since the download: check it again right before it runs.
    if ((await fileHash(downloaded.file, 'sha256', 'hex')) !== downloaded.sha256) {
      await rm(downloaded.file, { force: true })
      throw new Error('The download changed on disk.')
    }
    let failed: Error | null = null
    const onError = (error: Error): void => {
      failed = error
    }
    const note = this.kind === 'nsis' ? leaveNote(downloaded.version, downloaded.file) : null
    updater.on('error', onError)
    if (this.kind === 'nsis') {
      // With its window: an update takes a minute or more, and a silent one looks like the app
      // just closed. The installer asks nothing on an update and opens the app when it is done.
      updater.autoRunAppAfterInstall = restart
      ;(updater as NsisUpdater).quitAndInstall(false, restart)
    } else {
      updater.quitAndInstall(true, restart)
    }
    updater.removeListener('error', onError)
    if (failed) {
      if (note) rmSync(note, { force: true })
      throw failed
    }
  }

  async cleanUp(): Promise<void> {
    // Removes the pending folder with the installer of an update that is already in.
    const updater = (await this.create()) as unknown as {
      getOrCreateDownloadHelper(): Promise<{ clear(): Promise<void> }>
    }
    await (await updater.getOrCreateDownloadHelper()).clear()
  }
}

const run = promisify(execFile)
const tools: SwapTools = {
  run: async (command, args) => (await run(command, args, { maxBuffer: 1024 * 1024 })).stdout,
}

/** macOS: the zip of the release, checked and swapped in place (see util/macSwap). */
class MacInstaller implements Installer {
  private staged: Staged | null = null

  constructor(private readonly bundle: string) {}

  async download(release: PickedRelease, progress: (percent: number) => void): Promise<void> {
    const name = `Atrium-mac-${process.arch === 'arm64' ? 'arm64' : 'x64'}.zip`
    const { assets } = release
    const size = assets ? assets.get(name) : MAX_DOWNLOAD_BYTES
    if (!size || size > MAX_DOWNLOAD_BYTES || (assets && !assets.has('SHA256SUMS'))) {
      throw new Error('This release has no download for this Mac.')
    }
    const sums = await checksums(release)
    const sha256 = sumFor(sums, name)
    if (!sha256) throw new Error('The release lists no checksum for this file.')
    this.staged = null
    this.staged = await prepareBundle(
      {
        bundle: this.bundle,
        version: release.version,
        current: app.getVersion(),
        sha256,
        download: async (file) => {
          await download(fileUrl(release, name), {
            file,
            limit: size,
            progress: (bytes, total) => progress((bytes / (total || size)) * 100),
          })
        },
      },
      tools,
    )
  }

  async install(restart: boolean): Promise<void> {
    if (!this.staged) throw new Error('Nothing to install.')
    await swapBundle(this.bundle, this.staged, tools)
    // Starts the new bundle at the same path once this process has left, with the same arguments
    // but in sight: an app started hidden at login would otherwise come back only in the tray.
    if (restart) app.relaunch({ args: process.argv.slice(1).filter((arg) => arg !== '--hidden') })
    app.quit()
  }

  cleanUp(): Promise<void> {
    return cleanStaging(this.bundle)
  }
}

export interface UpdatesDeps {
  core: CoreSupervisor
  changed(state: UpdateState): void
  /** Whether nobody would notice a restart now. */
  unnoticed(): boolean
  /** What has to be there again after a restart that nobody asked for. */
  shows(): Pick<ComeBack, 'hidden' | 'chats'>
}

function lastComeBack(): ComeBack | null {
  try {
    return readComeBack(readFileSync(join(app.getPath('userData'), COME_BACK_FILE), 'utf8'))
  } catch {
    return null
  }
}

/** How Atrium was before it restarted for an update by itself just now; null at another start. */
export function comesBack(): ComeBack | null {
  const note = lastComeBack()
  if (!isBack(note, Date.now())) return null
  try {
    // Only for this start. The version stays, so it is not tried again.
    writeJsonSync(join(app.getPath('userData'), COME_BACK_FILE), { ...note, at: 0 })
  } catch {
    // Then the next start within a few minutes is a quiet one too.
  }
  return note
}

export class Updates {
  private readonly install: Install
  private readonly flow: UpdateFlow
  private betas: boolean | null = null

  constructor(deps: UpdatesDeps) {
    this.install = detectInstall({
      platform: process.platform,
      arch: process.arch,
      packaged: app.isPackaged,
      execPath: process.execPath,
      env: process.env,
      exists: existsSync,
      writable,
    })
    const install = this.install
    const installer =
      install.kind === 'manual'
        ? null
        : install.kind === 'mac'
          ? new MacInstaller(install.bundle)
          : new ElectronUpdaterInstaller(install.kind)
    this.flow = new UpdateFlow({
      install,
      // A copy under test stays offline unless it has its own update server.
      timed: app.isPackaged && !(process.argv.includes(DEV_FLAG) && !feed),
      find: () => findRelease(this.betas ?? false),
      download: (release, progress) => installer!.download(release, progress),
      // Once for each version: one that does not go in must not restart Atrium all night.
      // Not from a test server: nobody touches that computer, and the test presses the button itself.
      mayRestart: (release) =>
        !feed && deps.unnoticed() && lastComeBack()?.version !== release.version,
      apply: async (release, restart, byItself) => {
        if (byItself) {
          // Without the note it could go on forever, so then it waits for a person.
          writeJsonSync(join(app.getPath('userData'), COME_BACK_FILE), {
            version: release.version,
            at: Date.now(),
            ...deps.shows(),
          } satisfies ComeBack)
        }
        // The database must be closed and atriumd must not hold its own file.
        await deps.core.stop()
        try {
          await installer!.install(restart)
        } catch (error) {
          deps.core.start()
          throw error
        }
      },
      cleanUp: async () => installer?.cleanUp(),
      changed: deps.changed,
    })
  }

  getState(): UpdateState {
    return this.flow.getState()
  }

  setAuto(on: boolean): void {
    this.flow.setAuto(on)
  }

  /** Whether betas count. Changing it later forgets what was found and looks again. */
  setBeta(on: boolean): void {
    const first = this.betas === null
    this.betas = on
    if (!first) void this.flow.startOver()
  }

  check(): Promise<void> {
    return this.flow.check()
  }

  installNow(): Promise<void> {
    return this.flow.installNewest()
  }

  installsOnQuit(): boolean {
    return this.flow.installsOnQuit()
  }

  /** Quitting goes on whether or not the update went in; after an update the app comes back. */
  async installOnQuit(): Promise<void> {
    await this.flow.install(true).catch(() => app.quit())
  }

  async openDownload(): Promise<void> {
    const release = this.flow.found
    if (!release) return
    const install = this.install
    const file =
      install.kind === 'manual'
        ? install.file
        : install.kind === 'mac'
          ? `Atrium-mac-${process.arch === 'arm64' ? 'arm64' : 'x64'}.dmg`
          : null
    // Addresses are built here from our repository and a checked tag, never taken from outside.
    await shell.openExternal(
      file && (!release.assets || release.assets.has(file))
        ? `${REPO_URL}/releases/download/${encodeURIComponent(release.tag)}/${file}`
        : release.url,
    )
  }
}
