// Starts the built app against the demo core and drives it over the DevTools protocol.
// Used by screenshots.mjs and smoke.mjs. Needs `npm run build` and a core binary first.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..')
/** Only needed for a build in out/: a packaged app brings its own. */
const findElectron = () => createRequire(import.meta.url)('electron')
/** ATRIUM_OUT runs a build in another folder than "out". */
const entry = process.env.ATRIUM_OUT
  ? join(appDir, process.env.ATRIUM_OUT, 'main/index.js')
  : appDir
const exe = process.platform === 'win32' ? 'atriumd.exe' : 'atriumd'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * exe: start a packaged Atrium instead of the build in out/. env: extra variables for the app.
 * profile: keep this user-data folder (and do not delete it) instead of a temporary one.
 * timeout: how long to wait for the window, in ms (a portable build unpacks itself first).
 */
export async function launch({
  demo = true,
  port = 9333,
  args = [],
  exe: packaged,
  env = {},
  profile: own,
  timeout = 20_000,
} = {}) {
  const profile = own ?? mkdtempSync(join(tmpdir(), 'atrium-e2e-'))
  // A packaged app ignores ATRIUM_CORE_ARGS unless this flag is on its command line.
  const flags = [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    // The scripts look for English texts, whatever language the computer speaks.
    '--lang=en-US',
    ...(packaged ? ['--atrium-dev'] : []),
    ...args,
    // For a computer without a screen, see fixtures/display.mjs.
    ...(process.env.ATRIUM_FLAGS?.split(' ') ?? []),
  ]
  const child = spawn(packaged ?? findElectron(), packaged ? flags : [entry, ...flags], {
    env: {
      ...(packaged ? {} : { ATRIUM_CORE: join(appDir, '../core/bin', exe) }),
      ...process.env,
      ATRIUM_CORE_ARGS: demo ? '--demo' : '',
      ELECTRON_RENDERER_URL: '',
      ...env,
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  let ended = ''
  child.on('error', (error) => (ended = error.message))
  child.on('exit', (code, signal) => (ended ||= `the app stopped with ${signal ?? `code ${code}`}`))

  const page = await attach(port, timeout, () => ended).catch((error) => {
    child.kill()
    throw error
  })
  const { send } = page

  Object.assign(page, {
    pid: child.pid,
    profile,
    /** Resolves when the app has left. */
    exited: new Promise((resolve) => child.once('exit', resolve)),
    async close() {
      const gone = new Promise((resolve) => child.once('exit', resolve))
      void send('Browser.close').catch(() => undefined)
      await Promise.race([gone, sleep(5000)])
      child.kill()
      await sleep(500)
      if (own) return
      try {
        rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 })
      } catch (error) {
        // A virus scanner can hold a file for a while; a left-over folder is no failed test.
        console.warn(`could not remove ${profile}: ${error.code}`)
      }
    },
  })
  return page
}

/** Drives an app that already listens on this DevTools port. */
export async function attach(port, timeout = 20_000, ended = () => '') {
  let target
  let seen = []
  for (let i = 0; i < timeout / 200 && !target; i += 1) {
    await sleep(200)
    const list = await fetch(`http://127.0.0.1:${port}/json`)
      .then((r) => r.json())
      .catch(() => [])
    seen = list.map((t) => `${t.type} ${t.url}`)
    target = list.find((t) => t.type === 'page' && t.url.startsWith('atrium://'))
  }
  if (!target) {
    const state = ended() || 'the app is still running'
    throw new Error(
      `The app window did not open in ${timeout / 1000} s (${state}; pages: ${seen.join(', ') || 'none'})`,
    )
  }

  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = reject
  })
  let id = 0
  const pending = new Map()
  const problems = []
  // A call that is still open when the app leaves never gets an answer, so say so.
  const closed = () => socket.readyState !== WebSocket.OPEN
  const gone = () => new Error('the app closed')
  socket.onclose = () => {
    for (const { reject } of pending.values()) reject(gone())
    pending.clear()
  }
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (message.id) {
      const { resolve, reject } = pending.get(message.id)
      pending.delete(message.id)
      if (message.error) reject(new Error(message.error.message))
      else resolve(message.result)
    } else if (message.method === 'Runtime.exceptionThrown') {
      problems.push(message.params.exceptionDetails.exception?.description ?? 'exception')
    } else if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
      problems.push(`${message.params.entry.text} ${message.params.entry.url ?? ''}`)
    } else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      problems.push(message.params.args.map((a) => a.value ?? a.description).join(' '))
    }
  }
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      if (closed()) return reject(gone())
      id += 1
      pending.set(id, { resolve, reject })
      socket.send(JSON.stringify({ id, method, params }))
    })
  await send('Runtime.enable')
  await send('Log.enable')
  await send('Page.enable')

  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? 'eval failed')
    return result.value
  }

  return {
    send,
    problems,
    evaluate,
    sleep,
    async waitFor(expression, timeout = 10_000) {
      const end = Date.now() + timeout
      while (Date.now() < end) {
        if (await evaluate(`!!(${expression})`).catch(() => false)) return
        if (closed()) throw gone()
        await sleep(50)
      }
      throw new Error(`Timed out waiting for ${expression}`)
    },
    /**
     * Clicks the first element matching the selector whose text or label contains `text`. Waits for
     * it: a dialog loads the first time it opens, which takes a moment on a busy computer.
     */
    async click(selector, text = '', timeout = 10_000) {
      const find = `(() => {
        const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) =>
          (e.textContent + ' ' + (e.getAttribute('aria-label') ?? '')).includes(${JSON.stringify(text)}))
        if (!el) return null
        el.scrollIntoView({ block: 'nearest' })
        const r = el.getBoundingClientRect()
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
      })()`
      const end = Date.now() + timeout
      let point = await evaluate(find)
      while (!point && Date.now() < end) {
        if (closed()) throw gone()
        await sleep(50)
        point = await evaluate(find)
      }
      if (!point) throw new Error(`Nothing to click: ${selector} "${text}"`)
      const base = { ...point, button: 'left', clickCount: 1 }
      await send('Input.dispatchMouseEvent', { ...base, type: 'mouseMoved' })
      await send('Input.dispatchMouseEvent', { ...base, type: 'mousePressed' })
      await send('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased' })
    },
    type: (text) => send('Input.insertText', { text }),
    /** modifiers: 1 alt, 2 ctrl, 4 meta, 8 shift */
    async key(key, modifiers = 0) {
      const codes = { Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38, Tab: 9 }
      const code = codes[key] ?? key.toUpperCase().charCodeAt(0)
      const event = { key, modifiers, windowsVirtualKeyCode: code }
      const text = key === 'Enter' ? '\r' : key.length === 1 && !(modifiers & 6) ? key : undefined
      await send('Input.dispatchKeyEvent', {
        ...event,
        type: text ? 'keyDown' : 'rawKeyDown',
        text,
      })
      // When the key closes the frame that had the focus, such as Escape in a mail, there is
      // sometimes nobody left to answer this.
      await Promise.race([send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' }), sleep(1000)])
    },
    /** Fixed size, so screenshots do not depend on the screen. */
    size: (width, height, scale = 1) =>
      send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: scale,
        mobile: false,
      }),
    async screenshot(file) {
      const { data } = await send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(file, Buffer.from(data, 'base64'))
    },
  }
}
