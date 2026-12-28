// Updates an installed Atrium from a local server and checks the result: the notice shows, one
// click on "Restart to update" installs, the app comes back by itself and the profile is kept.
//   node scripts/update-test.mjs <installed app> <folder with the next version> <next version>
//   ATRIUM_UPDATE_PROFILE=<folder> keeps that profile, ATRIUM_UPDATE_OLD=<folder> also serves the
//   block map of the installed version, ATRIUM_RELAUNCH_PORT=<port> looks into the restarted app
//   when it got that DevTools port. ATRIUM_UPDATE_DOWNLOAD_ONLY=1 stops before anything is
// installed (check, download and verification only); ATRIUM_UPDATE_SHOTS=<folder> then also
// saves pictures of the notice and of Settings, About.
//
// The updated app restarts the way a user would get it: without --user-data-dir and without
// --atrium-dev, so it opens the normal profile of that build. The profile is therefore checked by
// starting it once more with the test profile. On Windows the installer also goes to wherever
// that build is registered, not beside the running file. So a full run needs a really installed
// copy, on a throwaway machine (CI) or of a build with its own name and appId.
// The folder holds what electron-builder wrote: the installer or zip and its latest/beta*.yml.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { makeKey, signSums } from '../../scripts/sign-release.mjs'
import { attach, launch } from './drive.mjs'

const [exeArg, filesArg, next] = process.argv.slice(2)
if (!next) {
  console.error('usage: update-test.mjs <installed app> <folder> <next version>')
  process.exit(2)
}
const exe = resolve(exeArg)
const files = resolve(filesArg)
const old = process.env.ATRIUM_UPDATE_OLD
const downloadOnly = Boolean(process.env.ATRIUM_UPDATE_DOWNLOAD_ONLY)
if (!downloadOnly && !process.env.CI && /^atrium(\.exe|-.*\.appimage)?$/i.test(basename(exe))) {
  console.error('This would update the Atrium of this computer and open its profile. See above.')
  process.exit(2)
}
const profile = process.env.ATRIUM_UPDATE_PROFILE ?? mkdtempSync(join(tmpdir(), 'atrium-update-'))
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
let step = 'starting'
const ok = (text) => {
  step = `after "${text}"`
  console.log(`ok    ${text}`)
}
const assert = (condition, message) => {
  if (!condition) throw new Error(message)
}
const watchdog = setTimeout(() => {
  console.error(`FAIL  update test took longer than four minutes, ${step}`)
  process.exit(1)
}, 240_000)

// A release as GitHub describes it, signed with a key that is only for this test.
const names = readdirSync(files).filter((name) => statSync(join(files, name)).isFile())
const sums = names
  .map((name) => {
    const sum = createHash('sha256').update(readFileSync(join(files, name)))
    return `${sum.digest('hex')}  ${name}`
  })
  .join('\n')
const key = makeKey()
const signature = signSums(sums, next, key.secret, [key.open])
const assets = [
  ...names.map((name) => ({ name, size: statSync(join(files, name)).size })),
  { name: 'SHA256SUMS', size: sums.length },
  { name: 'SHA256SUMS.sig', size: signature.length },
]
const release = { tag_name: `v${next}`, draft: false, assets }
const requests = []
/** Half of the systems also test the way around GitHub's hourly limit. */
const limited = process.platform !== 'win32' && process.arch === 'x64'

const server = createServer((request, response) => {
  const { pathname } = new URL(request.url, 'http://127.0.0.1')
  requests.push({ path: pathname, headers: request.headers })
  response.setHeader('content-type', 'application/octet-stream') // as GitHub does for files
  if (pathname === '/releases.atom') {
    return response.end(`<link href="https://github.com/IAMichan/Atrium/releases/tag/v${next}"/>`)
  }
  if (pathname.startsWith('/releases') && limited) {
    response.statusCode = 403
    return response.end('{"message":"API rate limit exceeded"}')
  }
  if (pathname.startsWith('/releases')) {
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(pathname.endsWith('latest') ? release : [release]))
    return
  }
  const match = /^\/download\/v([^/]+)\/([\w.-]+)$/.exec(pathname)
  const folder = match?.[1] === next ? files : old
  if (match?.[1] === next && match[2] === 'SHA256SUMS') return response.end(sums)
  if (match?.[1] === next && match[2] === 'SHA256SUMS.sig') return response.end(signature)
  const file = match && folder ? join(folder, match[2]) : null
  if (!file || !existsSync(file)) {
    response.statusCode = 404
    return response.end()
  }
  const size = statSync(file).size
  const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '')
  if (range) {
    response.statusCode = 206
    response.setHeader('content-range', `bytes ${range[1]}-${range[2]}/${size}`)
    response.setHeader('content-length', Number(range[2]) - Number(range[1]) + 1)
    createReadStream(file, { start: Number(range[1]), end: Number(range[2]) }).pipe(response)
    return
  }
  response.setHeader('content-length', size)
  createReadStream(file).pipe(response)
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const env = {
  ATRIUM_UPDATE_FEED: `http://127.0.0.1:${server.address().port}`,
  ATRIUM_UPDATE_KEY: key.open,
}

/** Processes of the installed app, without Chromium's helpers. */
function running() {
  if (process.platform === 'win32') {
    const script =
      `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $env:ATRIUM_FIND ` +
      `-and $_.CommandLine -notmatch '--type=' } | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }`
    return execFileSync('powershell', ['-NoProfile', '-Command', script], {
      env: { ...process.env, ATRIUM_FIND: exe },
      encoding: 'utf8',
    })
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => ({ pid: Number(line.split(' ')[0]), line }))
  }
  if (process.platform === 'darwin') {
    return execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.slice(line.indexOf(' ') + 1).startsWith(exe) && !/--type=/.test(line))
      .map((line) => ({ pid: Number(line.split(' ')[0]), line }))
  }
  // An AppImage runs from a mount or an unpacked folder; its variable names the file.
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid)
    .flatMap((name) => {
      try {
        const variables = readFileSync(`/proc/${name}/environ`, 'utf8').split('\0')
        const line = readFileSync(`/proc/${name}/cmdline`, 'utf8').replaceAll('\0', ' ')
        const app = variables.includes(`APPIMAGE=${exe}`) && /atrium/i.test(line)
        return app && !/--type=|atriumd|update-test/.test(line) ? [{ pid: Number(name), line }] : []
      } catch {
        return []
      }
    })
}

/**
 * Waits for the chats. The list only draws rows in a window that is on screen, and macOS stops
 * drawing a window that is behind another one, so only then the window is brought to the front.
 */
async function chatsShow(page) {
  const rows = `document.querySelector('.inbox-list .row-name')`
  const look = () =>
    page.evaluate(`(async () => ({
      visible: document.visibilityState,
      focus: document.hasFocus(),
      size: [innerWidth, innerHeight],
      drawing: await new Promise((done) => {
        requestAnimationFrame(() => done(true))
        setTimeout(() => done(false), 2000)
      }),
      list: document.querySelector('.inbox-list')?.getBoundingClientRect().height ?? null,
      text: document.body.innerText.slice(0, 300),
    }))()`)
  try {
    await page.waitFor(rows, 40_000)
  } catch (error) {
    const state = await look()
    console.log(`      no chats yet: ${JSON.stringify(state)}`)
    if (state.visible === 'visible' && state.drawing) {
      throw new Error(`${error.message}; ${page.problems.join(' | ') || 'no errors'}`, {
        cause: error,
      })
    }
    await page.send('Page.bringToFront')
    await page.waitFor(rows, 20_000).catch(async (again) => {
      throw new Error(`${again.message}; ${JSON.stringify(await look())}`, { cause: again })
    })
    console.log('      the window was not drawn; in front it is')
  }
}

const text = `update ${Date.now()}`
const settingsFile = join(profile, 'desktop-settings.json')
// A beta remembers by itself that this person gets betas; for a stable version it is a choice.
if (!next.includes('-') && !existsSync(settingsFile)) {
  writeFileSync(settingsFile, JSON.stringify({ version: 1, betaUpdates: true }))
}
let failed = false
try {
  let page = await launch({ exe, profile, env, port: 9340, timeout: 60_000 })
  const before = await page.evaluate(`window.atrium.getAppVersion()`)
  assert(before !== next, `already at ${next}`)
  await chatsShow(page)
  await page.evaluate(`localStorage.setItem('atrium-update-test', ${JSON.stringify(text)})`)
  ok(`version ${before} runs`)

  // Nobody presses "Check": the automatic check finds and downloads it.
  await page
    .waitFor(`document.querySelector('.update-notice .primary')`, 90_000)
    .catch(async (error) => {
      const state = await page.evaluate(`window.atrium.getUpdateState()`)
      throw new Error(`${error.message}; state ${JSON.stringify(state)}`)
    })
  const notice = await page.evaluate(`document.querySelector('.update-notice').innerText`)
  for (const part of ['A new version is ready', `Version ${next}`])
    assert(notice.includes(part), `odd notice: ${notice}`)
  ok(`downloaded ${next}: ${notice.replace(/\s+/g, ' ')}`)
  if (downloadOnly) {
    await shots(page, process.env.ATRIUM_UPDATE_SHOTS)
    checkRequests()
    // Off, then killed: quitting normally would install.
    await page.evaluate(`window.atrium.setDesktopSettings({ autoUpdate: false })`)
    process.kill(page.pid)
    finish(false)
  }

  const firstPid = page.pid
  await page.click('.update-notice .primary', 'Restart to update')
  const left = await Promise.race([page.exited.then(() => true), sleep(60_000).then(() => false)])
  assert(left, 'the app did not quit for the update')
  ok('the app quit')

  let back = []
  for (let i = 0; i < 90 && !back.length; i += 1) {
    await sleep(1000)
    back = running().filter((p) => p.pid !== firstPid)
  }
  assert(back.length, 'the app did not come back by itself')
  ok(`it came back: ${back[0].line}`)
  const port = process.env.ATRIUM_RELAUNCH_PORT ?? (process.platform === 'darwin' ? 9340 : null)
  if (port) {
    page = await attach(Number(port), 60_000)
    const version = await page.evaluate(`window.atrium.getAppVersion()`)
    assert(version === next, `came back as ${version}`)
    ok(`the restarted app is ${version}`)
    await page.send('Browser.close').catch(() => undefined)
    await sleep(3000)
  }
  for (const { pid } of running()) process.kill(pid)
  await sleep(3000)

  page = await launch({ exe, profile, env, port: 9341, timeout: 60_000 })
  const after = await page.evaluate(`window.atrium.getAppVersion()`)
  assert(after === next, `version ${after}, expected ${next}`)
  const marker = await page.evaluate(`localStorage.getItem('atrium-update-test')`)
  assert(marker === text, 'the settings of the window are gone')
  const kept = JSON.parse(readFileSync(settingsFile, 'utf8'))
  assert(kept.betaUpdates === true, 'the choice for betas is gone')
  // The demo core starts with fresh messages every time, so those say nothing about the update.
  await chatsShow(page)
  ok(`version ${after} with the same settings`)
  await page.close()

  checkRequests()
} catch (error) {
  failed = true
  console.log(`FAIL  ${error instanceof Error ? error.message : error}`)
  console.log(requests.map((r) => `      ${r.path}`).join('\n'))
  for (const { pid } of running()) process.kill(pid)
}
finish(failed)

function finish(failed) {
  clearTimeout(watchdog)
  server.close()
  console.log(failed ? 'the update test failed' : 'the update test passed')
  process.exit(failed ? 1 : 0)
}

/** No request may say more about this computer than the version of the app. */
function checkRequests() {
  const identified = requests.filter((r) => r.headers['x-user-staging-id'] !== undefined)
  assert(!identified.length, 'a request carried a user id')
  const agents = [...new Set(requests.map((r) => r.headers['user-agent']))]
  assert(
    agents.every((agent) => /^Atrium\/[\w.+-]+$/.test(agent)),
    `odd user agent: ${agents.join(' | ')}`,
  )
  assert(!existsSync(join(profile, '.updaterId')), 'an updater id was written')
  ok(`requests carry only the version: ${agents.join(', ')}`)
  for (const r of requests) console.log(`      ${r.path} ${r.headers.range ?? ''}`.slice(0, 120))
}

async function shots(page, folder) {
  if (!folder) return
  await page.size(1280, 800)
  for (const mode of ['light', 'dark']) {
    await page.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: mode }],
    })
    await sleep(500)
    await page.screenshot(join(folder, `notice-${mode}.png`))
  }
  await page.click('button[aria-label="Settings"]')
  await page.click('.settings nav button', 'About')
  await sleep(500)
  await page.screenshot(join(folder, 'about-dark.png'))
}
