// Start-up check of Atrium in the browser on a phone: how long from opening it until the chats are
// there. Prints medians; compare two builds by giving both. Everything runs on this computer, with
// sample chats, and the line and the processor of the phone are slowed down.
//
//   ATRIUM_BIN=<folder with atriumd and atrium-sync> node scripts/web-startup.mjs [build folder ...]
//
// Build folders are relative to app/ (default: out-web). WEB_RUNS sets the rounds (5), WEB_CPU how
// many times slower the processor is (4), WEB_RTT the ms there and back (120), CHROME the browser.
// WEB_SEARCH=<heavy seed directory> measures the command bar after sign-in instead.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { measureSearch } from './fixtures/search.mjs'

const bin = process.env.ATRIUM_BIN
if (!bin) {
  console.error('usage: ATRIUM_BIN=<folder> node scripts/web-startup.mjs [build ...]')
  process.exit(2)
}
const builds = process.argv.slice(2)
if (builds.length === 0) builds.push('out-web')
const runs = Number(process.env.WEB_RUNS ?? 5)
const cpu = Number(process.env.WEB_CPU ?? 4)
const rtt = Number(process.env.WEB_RTT ?? 120)
const search = process.env.WEB_SEARCH
const chrome =
  process.env.CHROME ??
  (process.platform === 'win32'
    ? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
    : 'google-chrome')
const BYTES_PER_MS = 1250 // 10 Mbit/s
const exe = process.platform === 'win32' ? '.exe' : ''
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const PASSWORD = 'only for this test 1'

/** The line of a phone: every new connection costs a trip, and then so does everything on it. */
function slowLine(port, to) {
  const open = new Set()
  const server = createServer((phone) => {
    const far = connect(to, '127.0.0.1')
    const pipe = (from, into, trips) => {
      let free = performance.now() + rtt * trips
      // Timers of different lengths can go off in another order; the bytes may not.
      const waiting = []
      from.on('data', (data) => {
        free = Math.max(free, performance.now()) + data.length / BYTES_PER_MS
        waiting.push(data)
        setTimeout(
          () => {
            const next = waiting.shift()
            if (into.writable) into.write(next)
          },
          Math.max(0, free - performance.now() + rtt / 2),
        )
      })
      const end = () => setTimeout(() => into.destroy(), rtt)
      from.on('close', end).on('error', end)
    }
    pipe(phone, far, 1)
    pipe(far, phone, 0)
    open.add(phone)
    phone.on('close', () => open.delete(phone))
  })
  server.listen(port, '127.0.0.1')
  return {
    /** A phone that was in a pocket has no connections left. */
    cut: () => open.forEach((socket) => socket.destroy()),
    stop: () => server.close(),
  }
}

async function until(what, run, within = 20_000) {
  const end = Date.now() + within
  let problem
  while (Date.now() < end) {
    try {
      const found = await run()
      if (found) return found
    } catch (error) {
      problem = error
    }
    await sleep(100)
  }
  throw new Error(`Waited too long for ${what} ${problem ?? ''}`)
}

/** A tab in a browser that is running, over the DevTools protocol. */
async function openTab(port) {
  const target = await until('a tab', () =>
    fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' }).then((r) => r.json()),
  )
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((done, fail) => ((socket.onopen = done), (socket.onerror = fail)))
  const pending = new Map()
  let id = 0
  socket.onmessage = ({ data }) => {
    const { id: of, result, error } = JSON.parse(data)
    if (error) pending.get(of).fail(new Error(error.message))
    else if (of) pending.get(of).done(result)
  }
  const send = (method, params = {}) =>
    new Promise((done, fail) => {
      pending.set((id += 1), { done, fail })
      socket.send(JSON.stringify({ id, method, params }))
    })
  const evaluate = async (expression) => {
    const { result, exceptionDetails: wrong } = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (wrong) throw new Error(wrong.exception?.description ?? 'eval failed')
    return result.value
  }
  await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  })
  await send('Emulation.setTouchEmulationEnabled', { enabled: true })
  return {
    send,
    evaluate,
    waitFor: (expression) => until(expression, () => evaluate(`!!(${expression})`)),
    close: async () => {
      await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`)
      socket.close()
    },
  }
}

const WATCH = `
  new MutationObserver((_, me) => {
    if (!document.querySelector('.inbox-list .row-name')) return
    me.disconnect()
    requestAnimationFrame(() => setTimeout(() => (window.shownAt = performance.now())))
  }).observe(document, { childList: true, subtree: true })`

async function measure(build, base) {
  const work = mkdtempSync(join(tmpdir(), 'atrium-web-'))
  const [serverPort, linePort, chromePort] = [base, base + 1, base + 2]
  const children = []
  const start = (file, args, env = {}) => {
    const child = spawn(file, args, {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    children.push(child)
    return child
  }
  const line = slowLine(linePort, serverPort)
  try {
    start(join(bin, `atrium-sync${exe}`), [], {
      ATRIUM_SYNC_ADDR: `127.0.0.1:${serverPort}`,
      ATRIUM_SYNC_DATA: join(work, 'sync'),
      ATRIUM_SYNC_SIGNUP: 'open',
      ATRIUM_SYNC_WEB: resolve(import.meta.dirname, '..', build),
    })
    const core = start(
      join(bin, `atriumd${exe}`),
      ['--demo'],
      search ? { ATRIUM_DEMO_COPY: resolve(search) } : {},
    )
    const { port, token } = await new Promise((done, fail) => {
      core.on('exit', () => fail(new Error('atriumd stopped')))
      core.stdout.on('data', (d) => /\{.*\}/.test(d) && done(JSON.parse(/\{.*\}/.exec(d)[0])))
    })
    const api = async (method, path, body) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`)
    }
    const server = `http://127.0.0.1:${serverPort}`
    await until('the server', () => fetch(server).then((r) => r.ok))
    await api('POST', '/v1/sync/signup', { server, user: 'phone', password: PASSWORD })
    await api('PUT', '/v1/sync/options', { web_access: true })

    start(chrome, [
      '--headless=new',
      `--remote-debugging-port=${chromePort}`,
      `--user-data-dir=${join(work, 'chrome')}`,
      '--no-first-run',
      '--lang=en-US',
      'about:blank',
    ])
    const url = `http://localhost:${linePort}/`
    const visit = async (ready) => {
      const tab = await openTab(chromePort)
      await tab.send('Emulation.setCPUThrottlingRate', { rate: cpu })
      await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: WATCH })
      // The first time somebody has to sign in, which is behind the page about Atrium.
      await tab.send('Page.navigate', { url: ready ? `${url}#sign-in` : url })
      if (ready) await ready(tab)
      await tab.waitFor('window.shownAt')
      return tab
    }
    const first = await visit(async (tab) => {
      await tab.waitFor(`document.querySelector('input[type=password]')`)
      await tab.evaluate(`document.querySelector('.web-stay input').click()`)
      for (const [field, text] of [
        ['input[autocomplete=username]', 'phone'],
        ['input[type=password]', PASSWORD],
      ]) {
        await tab.evaluate(`document.querySelector('${field}').focus()`)
        await tab.send('Input.insertText', { text })
      }
      await tab.evaluate(`document.querySelector('.web-gate button[type=submit]').click()`)
      // A fresh profile may be offered a passkey. Keep the test on the password sign-in path.
      const skip = `[...document.querySelectorAll('.web-gate button')].find(b => b.textContent === 'Not now')`
      await tab.waitFor(`window.shownAt || ${skip}`)
      await tab.evaluate(`(${skip})?.click()`)
    })
    if (search) {
      await first.waitFor("performance.getEntriesByName('atrium:list').length")
      await sleep(3500) // let the rest of the inbox arrive
      await first.evaluate("document.querySelector('.inbox-search').click()")
      console.log(build)
      await measureSearch(first)
      await first.close()
      return
    }
    await sleep(9000) // what a page does in peace: its files and the list for the next visit
    await first.close()

    const seen = []
    for (let i = -1; i < runs; i += 1) {
      line.cut()
      await sleep(300)
      const tab = await visit()
      await tab.waitFor(`performance.getEntriesByName('atrium:list').length`)
      const result = await tab.evaluate(`({
        paint: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? NaN,
        chats: window.shownAt,
        fresh: performance.getEntriesByName('atrium:list')[0].startTime,
      })`)
      if (i >= 0) seen.push(result)
      await sleep(500)
      await tab.close()
    }
    return Object.fromEntries(
      Object.keys(seen[0]).map((k) => [k, Math.round(median(seen.map((r) => r[k])))]),
    )
  } finally {
    line.stop()
    line.cut()
    for (const child of children.reverse()) child.kill()
    await sleep(1000)
    try {
      rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
    } catch (error) {
      console.warn(`could not remove ${work}: ${error.code}`)
    }
  }
}

const table = {}
for (const [i, build] of builds.entries())
  table[build] = await measure(build, Number(process.env.PERF_PORT ?? 9410) + i * 10)
if (!search) {
  console.log(`ms since the page was opened, median of ${runs}; fresh: from the computer itself`)
  console.table(table)
}
process.exit(0)
