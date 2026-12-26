// Start-up check: how long from starting the program until the chat list is on screen, and where
// that time goes. Prints medians; compare two builds by giving both.
//
//   ATRIUM_CORE=<core binary> node scripts/startup.mjs <seeded data dir> [build folder ...]
//
// Build folders are relative to app/ (default: out). They take turns, so a busy moment of the
// computer hits all of them. Each build gets its own copy of the seed and its own profile.
// ATRIUM_BASE_CORE overrides the core for the second build. STARTUP_RUNS sets the rounds (7).
import { spawn } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { attach } from './drive.mjs'

const [source, ...builds] = process.argv.slice(2)
if (!source || !process.env.ATRIUM_CORE) {
  console.error('usage: ATRIUM_CORE=<core> node scripts/startup.mjs <seeded data dir> [build ...]')
  process.exit(2)
}
if (builds.length === 0) builds.push('out')
const runs = Number(process.env.STARTUP_RUNS ?? 7)
const port = Number(process.env.PERF_PORT ?? 9351)
const appDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const electron = createRequire(import.meta.url)('electron')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

const work = mkdtempSync(join(tmpdir(), 'atrium-startup-'))
const data = (build) => join(work, `data-${builds.indexOf(build)}`)

async function start(build) {
  const profile = join(work, `profile-${build.replace(/\W/g, '_')}`)
  const began = Date.now()
  const child = spawn(
    electron,
    [
      join(appDir, build, 'main/index.js'),
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${port}`,
      '--lang=en-US',
      ...(process.env.ATRIUM_FLAGS?.split(' ') ?? []),
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
    ],
    {
      env: {
        ...process.env,
        ATRIUM_CORE:
          build === builds[1] && process.env.ATRIUM_BASE_CORE
            ? process.env.ATRIUM_BASE_CORE
            : process.env.ATRIUM_CORE,
        ATRIUM_CORE_ARGS: `--data-dir ${data(build)}`,
        ELECTRON_RENDERER_URL: '',
      },
      stdio: 'ignore',
    },
  )
  const left = new Promise((resolve) => child.once('exit', resolve))
  const page = await attach(port)
  try {
    await page.waitFor(`document.querySelector('.inbox-list .row-name')`, 30_000)
    await sleep(600)
    // Everything below was recorded by the page itself, so connecting to it costs nothing here.
    const seen = await page.evaluate(`(() => {
      const at = (t) => performance.timeOrigin + t
      const paint = performance.getEntriesByName('first-contentful-paint')[0]
      const chats = performance.getEntriesByType('resource').find((e) => e.name.includes('/v1/chats?'))
      const health = performance.getEntriesByType('resource').find((e) => e.name.includes(':') && e.name.includes('/v1/'))
      const list = performance.getEntriesByName('atrium:list')[0]
      return {
        page: performance.timeOrigin,
        paint: paint ? at(paint.startTime) : NaN,
        api: health ? at(health.startTime) : NaN,
        chats: chats ? at(chats.responseEnd) : NaN,
        list: list ? at(list.startTime) : NaN,
      }
    })()`)
    return Object.fromEntries(Object.entries(seen).map(([k, t]) => [k, Math.round(t - began)]))
  } finally {
    void page.send('Browser.close').catch(() => undefined)
    await Promise.race([left, sleep(5000)])
    child.kill()
    await sleep(400)
  }
}

const results = Object.fromEntries(builds.map((b) => [b, []]))
try {
  for (const build of builds) cpSync(source, data(build), { recursive: true })
  // The first two starts of a profile fill Chromium's caches and do not count.
  for (let i = -2; i < runs; i += 1)
    for (const build of builds) {
      const result = await start(build)
      if (i >= 0) results[build].push(result)
    }
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}

console.log('ms since the program was started, median of', runs)
console.table(
  Object.fromEntries(
    builds.map((b) => [
      b,
      Object.fromEntries(
        Object.keys(results[b][0]).map((k) => [k, median(results[b].map((r) => r[k]))]),
      ),
    ]),
  ),
)
