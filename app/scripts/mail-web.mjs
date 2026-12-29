// Tests the web mailboxes in the real app against pages that imitate Outlook on the web and Gmail
// (scripts/fixtures). Every host name is mapped to a server on this computer, so nothing reaches a
// provider and the app needs no switch to test it. Needs a build (npm run build), the core
// (make core) and openssl. Exit code 1 on any failure.
//   node scripts/mail-web.mjs            ATRIUM_OUT=out-x for a build in another folder,
//   ATRIUM_ONLY=pages,ahead,lists,archive,data,pictures,gmail,inbox,other,send,sure,files,signs,silent,refuse,lost,memory to run a part
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDisplay } from './fixtures/display.mjs'
import { LOGO, startMailServer } from './fixtures/mail-server.mjs'

const started = Date.now()
const results = []
const running = new Set()
const assert = (condition, message) => {
  if (!condition) throw new Error(message)
}
const same = (got, want, what) =>
  assert(
    JSON.stringify(got) === JSON.stringify(want),
    `${what}: ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`,
  )
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
/** A value as code for the page: JSON without what means something else in a script. */
const inCode = (value) =>
  JSON.stringify(value).replace(
    /[<>\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
const appDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const temp = mkdtempSync(join(tmpdir(), 'atrium-mail-'))

// The built app with an empty page of its own: only the bridge, so the screens of Atrium do not
// give the web mailboxes other orders in the middle of a test.
const built = join(temp, 'out')
for (const part of ['main', 'preload']) {
  cpSync(join(appDir, process.env.ATRIUM_OUT ?? 'out', part), join(built, part), {
    recursive: true,
  })
}
mkdirSync(join(built, 'renderer'))
writeFileSync(
  join(built, 'renderer/index.html'),
  '<!doctype html><title>Test</title><div id="root"><p>test</p></div><script src="test.js"></script>',
)
writeFileSync(
  join(built, 'renderer/test.js'),
  `window.states = {}
window.mailtos = []
window.recent = []
window.atrium.onMailWebState((s) => { window.states[s.id] = s })
window.atrium.onMailWebRecent((r) => window.recent.push(r))
window.atrium.onMailto((url) => window.mailtos.push(url))`,
)
process.env.ATRIUM_OUT = relative(appDir, built)
const { launch } = await import('./drive.mjs')

const HOME = {
  outlook: 'https://outlook.office.com/mail/',
  'outlook-live': 'https://outlook.live.com/mail/',
  'gmail-web': 'https://mail.google.com/mail/',
}
const box = (id, provider = 'outlook', more = {}) => ({
  ...{ id, name: `Box ${id}`, provider, url: HOME[provider], session: id },
  account: `${id}@example.com`,
  ...more,
})
const BOUNDS = { x: 100, y: 50, width: 900, height: 600 }

/** Chromium keeps its sandbox when the system lets it; a plain checkout on Ubuntu may not. */
function sandboxArgs() {
  if (process.platform !== 'linux') return []
  const read = (file) => {
    try {
      return readFileSync(file, 'utf8').trim()
    } catch {
      return ''
    }
  }
  return read('/proc/sys/kernel/apparmor_restrict_unprivileged_userns') === '1'
    ? ['--no-sandbox']
    : []
}

/** Starts Atrium with an empty page: only its bridge, so its own screens do not interfere. */
async function start(name, port, display, options) {
  const server = await startMailServer(options)
  const steps = []
  const step = async (what, fn) => {
    const from = Date.now()
    let line
    try {
      const note = await fn()
      line = `ok    ${name}: ${what}${note ? ` (${note})` : ''}`
      results.push(true)
    } catch (error) {
      line = `FAIL  ${name}: ${what}: ${error instanceof Error ? error.message : error}`
      results.push(false)
    }
    console.log(`${line} [${((Date.now() - from) / 1000).toFixed(1)} s]`)
    steps.push(line)
  }
  // Links for the browser land in a file instead.
  const bin = join(temp, `${name}-bin`)
  const opened = join(temp, `${name}-opened`)
  mkdirSync(bin)
  writeFileSync(opened, '')
  writeFileSync(join(bin, 'xdg-open'), `#!/bin/sh\necho "$1" >> '${opened}'\n`)
  chmodSync(join(bin, 'xdg-open'), 0o755)

  const profile = join(temp, `${name}-profile`)
  const env = { ...display.env, PATH: `${bin}:${process.env.PATH}` }
  const args = [
    ...display.args,
    ...sandboxArgs(),
    `--host-resolver-rules=MAP * 127.0.0.1:${server.port}, EXCLUDE 127.0.0.1`,
    '--ignore-certificate-errors',
  ]
  const open = async (more = []) => {
    const page = await launch({ port, profile, env, args: [...args, ...more], timeout: 40_000 })
    running.add(page.pid)
    void page.exited.then(() => running.delete(page.pid))
    await page.waitFor('window.states', 20_000)
    page.problems.length = 0
    return Object.assign(page, helpers(page, port))
  }
  return { server, step, open, profile, opened: () => readFileSync(opened, 'utf8'), args, env }
}

/** All web pages of the app, also the hidden ones. */
async function targets(port) {
  const list = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json())
  return list.filter((t) => /^https?:/.test(t.url) && !['iframe', 'worker'].includes(t.type))
}

async function inTarget(target, expression) {
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = reject
  })
  const answer = new Promise((resolve, reject) => {
    socket.onmessage = ({ data }) => resolve(JSON.parse(data))
    socket.onclose = () => reject(new Error('the page closed'))
  })
  socket.send(
    JSON.stringify({
      ...{ id: 1, method: 'Runtime.evaluate' },
      params: { expression, awaitPromise: true, returnByValue: true, userGesture: true },
    }),
  )
  const { result } = await answer
  socket.close()
  if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description)
  return result?.result?.value
}

/**
 * Like a window on another workspace or with the screen off: no frames, so Outlook empties its list and
 * fills it no more. Chromium only does that with a real screen, so here the page is told to.
 */
async function stopDrawing(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve) => (socket.onopen = resolve))
  let id = 0
  let answer = () => undefined
  const worlds = []
  socket.onmessage = ({ data }) => {
    const { id: answered, method, params } = JSON.parse(data)
    if (method === 'Runtime.executionContextCreated') worlds.push(params.context.id)
    if (answered === id) answer()
  }
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      id += 1
      answer = resolve
      socket.send(JSON.stringify({ id, method, params }))
    })
  await send('Runtime.enable')
  for (const contextId of worlds) {
    const expression = 'window.dark = true; window.requestAnimationFrame = () => 0; true'
    await send('Runtime.evaluate', { contextId, expression })
  }
  socket.close()
}

function helpers(page, port) {
  const call = (code) => page.evaluate(`window.atrium.${code}`)
  const poll = async (ask, what, ms = 15_000) => {
    const end = Date.now() + ms
    let last
    while (Date.now() < end) {
      last = await ask().catch((error) => error.message)
      if (last === true) return
      await sleep(100)
    }
    throw new Error(`waited too long for ${what} (${JSON.stringify(last)})`)
  }
  const state = (id) => page.evaluate(`window.states[${JSON.stringify(id)}]`)
  return {
    poll,
    state,
    sync: (boxes, settings) =>
      call(`mailWebSync(${JSON.stringify(boxes)}, ${JSON.stringify(settings)})`),
    show: (id, bounds = BOUNDS) =>
      call(`mailWebShow(${JSON.stringify(id)}, ${JSON.stringify(bounds)})`),
    run: (mailbox_id, action, more = {}) =>
      call(
        `mailWebRun(${JSON.stringify({ id: `j${Math.random()}`, mailbox_id, action, ...more })})`,
      ),
    refused: async (promise, pattern) => {
      const message = await promise.then(
        (value) => `it gave ${JSON.stringify(value)}`,
        (error) => String(error.message),
      )
      assert(pattern.test(message), `odd answer: ${message}`)
    },
    until: (id, status, unread) =>
      poll(
        async () => {
          const now = await state(id)
          return (now?.status === status && (unread === undefined || now.unread === unread)) || now
        },
        `${id} to be ${status} ${unread ?? ''}`,
      ),
    /** Signs in like a person: in the page that shows. */
    signIn: async (who) => {
      await poll(async () => {
        const login = (await targets(port)).find((t) => /login\.|accounts\./.test(t.url))
        if (!login) return 'no sign-in page'
        await inTarget(
          login,
          `document.querySelector('[name=loginfmt]').value='${who}@example.com';document.querySelector('form').requestSubmit()`,
        )
        return true
      }, 'the sign-in page')
    },
  }
}

// How the pages behave for a person: signing in, unread, windows, safety, zoom, signing out.
async function testPages(display) {
  const port = 9351
  const app = await start('pages', port, display, {
    anna: { lang: 'nl' },
    bert: { lang: 'de', bare: true },
    gina: { lang: 'nl', count: 12 },
  })
  const { server, step } = app
  let page = await app.open(['mailto:first@example.com?subject=Hi'])
  const boxes = [
    box('anna'),
    box('bert', 'outlook-live'),
    box('gina', 'gmail-web'),
    box('info', 'outlook', { url: `${HOME.outlook}info@example.com/`, session: 'anna' }),
  ]
  const settings = { awake: 2, checkMinutes: 0 }
  /** The page on the screen, once it shows mail. */
  const visibleTarget = async () => {
    let found
    await page.poll(async () => {
      found = (await targets(port)).find((t) => /outlook\.office/.test(t.url))
      return found ? inTarget(found, `!!document.querySelector('[role=treeitem]')`) : 'no page'
    }, 'the page of Outlook')
    return found
  }
  try {
    await step('a mailto: link from the first start arrives', async () => {
      await page.waitFor('window.mailtos.length === 1')
      same(await page.evaluate('window.mailtos'), ['mailto:first@example.com?subject=Hi'], 'links')
    })
    await step('a mailto: link from a second start arrives', async () => {
      const electron = createRequire(import.meta.url)('electron')
      spawnSync(
        electron,
        [
          join(built, 'main/index.js'),
          `--user-data-dir=${app.profile}`,
          ...app.args,
          'mailto:second@example.com',
        ],
        { env: { ...process.env, ...app.env, ELECTRON_RENDERER_URL: '' }, timeout: 15_000 },
      )
      await page.waitFor(`window.mailtos[1] === 'mailto:second@example.com'`)
    })
    await step('wrong arguments are refused', async () => {
      const bad = [
        [[box('../x')], settings],
        [[box('a', 'outlook', { url: 'https://evil.example.com/' })], settings],
        [[box('a', 'owa', { url: 'http://mail.example.com/' })], settings],
        [[box('a'), box('a')], settings],
        [[box('a')], { awake: 11, checkMinutes: 5 }],
        ['x', settings],
      ]
      for (const [list, s] of bad) await page.refused(page.sync(list, s), /Invalid mailboxes/)
    })
    await step('nothing is made before it is needed', async () => {
      await page.sync(boxes, settings)
      await sleep(500)
      same((await targets(port)).length, 0, 'pages')
      same(await page.state('anna'), { id: 'anna', status: 'asleep', unread: null }, 'state')
    })
    await step('a new mailbox shows the sign-in page, then its unread mail (Dutch)', async () => {
      await page.show('anna')
      await page.until('anna', 'signed_out')
      await page.signIn('anna')
      await page.until('anna', 'ready', 3)
    })
    await step('unread follows the page', async () => {
      server.user('anna').inbox[5].unread = true
      await page.until('anna', 'ready', 4)
    })
    await step('the folders are in the state, and one of them opens in the page', async () => {
      await page.poll(
        async () =>
          ((await page.state('anna'))?.folders?.length ?? 0) > 2 || (await page.state('anna')),
        'the folders of anna',
      )
      const { folders } = await page.state('anna')
      assert(
        folders.every((f) => f.name && f.key && f.depth >= 0),
        'a folder without a name',
      )
      const other = folders.find((f) => !f.selected && !/in$/i.test(f.name))
      assert(other, `no other folder in ${JSON.stringify(folders)}`)
      same(
        await page.evaluate(`window.atrium.mailWebFolder('anna', ${JSON.stringify(other.key)})`),
        true,
        'opened',
      )
      await page.poll(
        async () =>
          (await page.state('anna')).folders.find((f) => f.selected)?.name === other.name ||
          (await page.state('anna')).folders.map((f) => f.name + f.selected),
        `${other.name} to be the open folder`,
      )
      same(
        await page.evaluate(`window.atrium.mailWebFolder('anna', 'nope|Nothing at all')`),
        false,
        'unknown',
      )
    })
    await step('outlook.com without folder names works (German)', async () => {
      await page.show('bert')
      await page.signIn('bert')
      await page.until('bert', 'ready', 3)
    })
    await step('Gmail works, and the least recently used page went', async () => {
      await page.show('gina')
      await page.signIn('gina')
      await page.until('gina', 'ready', 3)
      same((await page.state('anna')).status, 'asleep', 'anna')
      same((await targets(port)).length, 2, 'pages')
    })
    await step('a shared mailbox uses the sign-in of the other', async () => {
      await page.show('info')
      await page.until('info', 'ready', 4)
    })
    await step('the page has no bridge, no Node and no rights', async () => {
      const found = await inTarget(
        await visibleTarget(),
        `(async () => ({
          atrium: typeof window.atrium, require: typeof require, process: typeof process,
          script: typeof globalThis.atriumMail,
          agent: /electron|atrium/i.test(navigator.userAgent),
          notify: await Notification.requestPermission(),
          place: (await navigator.permissions.query({ name: 'geolocation' })).state,
          paste: await navigator.clipboard.readText().then(() => 'read', () => 'refused'),
          camera: await (navigator.mediaDevices?.getUserMedia({ audio: true }) ?? Promise.reject()).then(() => 'open', () => 'refused'),
        }))()`,
      )
      same(
        found,
        {
          ...{ atrium: 'undefined', require: 'undefined', process: 'undefined' },
          ...{ script: 'undefined', agent: false, notify: 'denied', place: 'denied' },
          ...{ paste: 'refused', camera: 'refused' },
        },
        'the page has',
      )
    })
    await step('a page cannot leave https', async () => {
      const before = (await visibleTarget()).url
      await inTarget(await visibleTarget(), `void (location.href = 'http://plain.example.com/')`)
      await sleep(500)
      same((await visibleTarget()).url, before, 'address')
      await inTarget(await visibleTarget(), `void (location.href = '/fixture/to-http')`)
      await sleep(500)
      assert(!(await targets(port)).some((t) => t.url.startsWith('http:')), 'it went to http')
      await page.evaluate(`window.atrium.mailWebAction('info', 'home')`)
      await page.until('info', 'ready')
    })
    await step('links go to the browser, windows of the provider share the sign-in', async () => {
      await inTarget(
        await visibleTarget(),
        `window.open('https://news.example.com/a?b=c'); window.open('file:///etc/passwd'); window.open('/mail/sentitems', '_blank', 'width=500,height=400'); 0`,
      )
      const child = async () => (await targets(port)).find((t) => t.url.endsWith('/mail/sentitems'))
      await page.poll(async () => !!(await child()), 'the window')
      await page.poll(async () => /news/.test(app.opened()), 'the browser')
      same(app.opened().trim(), 'https://news.example.com/a?b=c', 'opened')
      same(
        await inTarget(
          await child(),
          `document.cookie.includes('who=anna') + typeof window.atrium`,
        ),
        'trueundefined',
        'the window',
      )
      await inTarget(await child(), 'window.close()').catch(() => undefined)
      await page.poll(async () => !(await child()), 'the window to close')
    })
    await step('the place follows the zoom of the window', async () => {
      const size = async () => inTarget(await visibleTarget(), '[innerWidth, innerHeight]')
      same(await size(), [900, 600], 'size')
      await page.evaluate('window.atrium.setZoom(0.8)')
      await page.show('info')
      await page.poll(async () => String(await size()) === '720,480', 'the new size')
      await page.evaluate('window.atrium.setZoom(1)')
    })
    await step('a job does not touch the page on the screen', async () => {
      await page.show('anna')
      await page.until('anna', 'ready')
      await inTarget(await visibleTarget(), 'void (window.mine = 1)')
      const { messages } = await page.run('anna', 'list', { limit: 2 })
      same(messages.length, 2, 'messages')
      const pages = (await targets(port)).filter((t) => /outlook\.office/.test(t.url))
      const mine = await Promise.all(pages.map((t) => inTarget(t, 'window.mine ?? 0')))
      same(mine.sort(), [0, 0, 1].slice(-pages.length), 'pages of anna')
    })
    await step('the window loads again: the page goes and the states come back', async () => {
      await page.send('Page.reload')
      await page.waitFor('window.states && !window.states.anna')
      await page.sync(boxes, settings)
      await page.until('anna', 'ready')
    })
    await step('people stay signed in after a restart', async () => {
      await sleep(500)
      await page.close()
      page = await app.open()
      await page.sync(boxes, settings)
      await page.show('anna')
      await page.until('anna', 'ready')
    })
    await step('signing out forgets the sign-in, also of the shared mailbox', async () => {
      await page.evaluate(`window.atrium.mailWebSignOut('anna')`)
      await page.until('anna', 'signed_out')
      await page.until('info', 'signed_out')
      await page.refused(page.run('info', 'list'), /signed out of Box info/)
      await page.signIn('anna')
      await page.until('anna', 'ready')
      await page.until('info', 'asleep')
    })
    await step('a removed mailbox loses its sign-in, unless another one uses it', async () => {
      await page.evaluate('window.atrium.mailWebHide()')
      await page.sync(
        boxes.filter((b) => b.id !== 'anna'),
        settings,
      )
      await page.show('info')
      await page.until('info', 'ready')
      await page.sync(
        boxes.filter((b) => !['anna', 'info'].includes(b.id)),
        settings,
      )
      await page.sync(boxes, settings)
      await page.show('info')
      await page.until('info', 'signed_out')
      await page.show('gina')
      await page.until('gina', 'ready')
    })
    await step('a sync while a page opens does not stop it', async () => {
      await page.evaluate(
        `(() => {
          const [boxes, settings] = ${JSON.stringify([boxes.map((b) => ({ ...b, name: 'New name' })), settings])}
          window.atrium.mailWebHide()
          void window.atrium.mailWebSync(boxes, settings)
          window.atrium.mailWebShow('bert', ${JSON.stringify(BOUNDS)})
          return window.atrium.mailWebSync(boxes, settings)
        })()`,
      )
      await page.until('bert', 'ready')
      await page.poll(async () => (await targets(port)).some((t) => /live/.test(t.url)), 'bert')
    })
    await step('a mailbox that was removed while Atrium was closed leaves nothing', async () => {
      const folder = join(app.profile, 'Partitions')
      assert(readdirSync(folder).includes('mail-gina'), 'no folder of gina')
      await page.close()
      page = await app.open()
      await page.sync([], settings)
      assert(readdirSync(folder).includes('mail-gina'), 'an empty list removed a sign-in')
      await page.sync(
        boxes.filter((b) => b.id !== 'gina'),
        settings,
      )
      assert(!readdirSync(folder).includes('mail-gina'), 'the folder is still there')
    })
    await step(
      'without a connection the page makes place for a message, and comes back',
      async () => {
        await page.show('bert')
        await page.until('bert', 'ready')
        server.block(true)
        await page.evaluate(`window.atrium.mailWebAction('bert', 'home')`)
        await page.until('bert', 'failed')
        same((await targets(port)).length, 0, 'pages')
        await page.refused(page.run('bert', 'list'), /could not be opened. Check your internet/)
        server.block(false)
        await page.evaluate(`window.atrium.mailWebAction('bert', 'reload')`)
        await page.until('bert', 'ready')
      },
    )
  } finally {
    await page.close()
    server.stop()
  }
}

const mail = (n, more = {}) => ({
  mail: {
    ...{ to: [{ email: 'jan@example.com' }], cc: [], bcc: [], subject: `Plan & <b> ${n}` },
    ...{ text: 'Hello Jan,\n\nIs 5 < 6?\n  Yes & no.\n', files: null, ...more },
  },
})
const asWritten = (body) =>
  assert(
    /^Hello Jan,\n+Is 5 < 6\?\n+\s*Yes & no\.\n+Kind regards, Me$/.test(body.trim()),
    `odd text: ${JSON.stringify(body)}`,
  )

/** A part that does jobs: signs in as each user, then looks at none of them. */
const jobPart = (name, port, users, more, test) => async (display) => {
  const app = await start(name, port, display, users)
  const page = await app.open()
  try {
    const boxes = Object.keys(users).map((id) => box(id, id === 'gmail' ? 'gmail-web' : 'outlook'))
    await page.sync([...boxes, ...more], { awake: 1, checkMinutes: 0 })
    for (const { id } of boxes) {
      await page.show(id)
      await page.signIn(id)
      await page.until(id, 'ready')
    }
    await page.evaluate('window.atrium.mailWebHide()')
    await test({ ...app, page, last: () => app.server.sends.at(-1) })
  } finally {
    await page.close()
    app.server.stop()
  }
}

// ATRIUM_ONLY=speed measures repeated reads with the page already open. Check the keys every time.
const testSpeed = jobPart(
  'speed',
  9365,
  {
    outlook: { lang: 'en', count: 60, data: true },
    split: { lang: 'nl', count: 60, data: true, tabs: true },
    plain: { lang: 'en', count: 60 },
    small: { lang: 'en', count: 7 },
    gmail: { lang: 'en', count: 60 },
  },
  [],
  async ({ page, server, step }) => {
    for (const id of ['outlook', 'split', 'plain', 'small', 'gmail']) {
      await step(id, async () => {
        const { inbox } = server.user(id)
        const expected =
          id === 'split' ? [inbox.filter((m) => !m.other), inbox.filter((m) => m.other)] : [inbox]
        const keys = (rows) => rows.map((m) => m.key)
        const times = []
        for (let i = 0; i < 6; i++) {
          const start = Date.now()
          const { parts } = await page.run(id, 'recent')
          if (i) times.push(Date.now() - start)
          same(
            parts.map((part) => [part.tab, keys(part.messages)]),
            expected.map((rows, index) => [
              id === 'split' ? ['focused', 'other'][index] : '',
              keys(rows.slice(0, 30)),
            ]),
            'newest mail',
          )
        }
        return `median ${times.sort((a, b) => a - b)[2]} ms`
      })
    }
  },
)

const testPictures = jobPart(
  'pictures',
  9366,
  { logo: { data: true, missingPicture: true } },
  [],
  async ({ page, server, step }) => {
    await step('a broken picture in an older mail does not hold up the open one', async () => {
      const { key } = server.user('logo').inbox[0]
      await page.run('logo', 'read', { key, whole: true })
      const start = Date.now()
      const { pictures } = await page.run('logo', 'pictures', { key, cids: ['LOGO.png@01DB'] })
      const ms = Date.now() - start
      same(pictures, [{ cid: 'logo.png@01DB', type: 'image/png', data: LOGO }], 'the logo')
      assert(ms < 5000, `waited ${ms} ms for the other picture`)
      return `${ms} ms`
    })
  },
)

const team = (session) =>
  box('team', 'outlook', { url: `${HOME.outlook}team@example.com/`, session })

const testLists = jobPart(
  'lists',
  9352,
  {
    en: { lang: 'en' },
    nl: { lang: 'nl', menuOnly: true, tabs: true },
    de: { lang: 'de', hover: true, without: 'junkemail' },
    tight: { lang: 'nl', count: 12, narrow: true },
    deep: { lang: 'nl', count: 12, tree: true, unsigned: true },
  },
  [box('nobody')],
  async ({ page, server, step }) => {
    for (const who of ['en', 'nl', 'de']) {
      await step(`${who}: list, also below what the page draws`, async () => {
        const { messages } = await page.run(who, 'list', { limit: 30 })
        same(
          messages.map((m) => m.key),
          server
            .user(who)
            .inbox.slice(0, 30)
            .map((m) => m.key),
          'keys',
        )
        same(
          messages[0],
          {
            key: server.user(who).inbox[0].key,
            from: 'Sender 0 <sender0@example.com>',
            subject: `Subject 0 of ${who}`,
            snippet: 'First words of mail 0',
            date_text: 'Tue 12/22/2026 23:59',
            date: new Date(2026, 11, 22, 23, 59).getTime(),
            unread: true,
          },
          'message',
        )
        same(messages.filter((m) => m.unread).length, 3, 'unread')
      })
      await step(`${who}: read, mark, archive and trash the right mail`, async () => {
        const inbox = server.user(who).inbox
        const [first, , , , , , , , , , , , , , , , , , , , far] = inbox.map((m) => m.key)
        const read = await page.run(who, 'read', { key: far })
        same(
          read,
          {
            subject: `Subject 20 of ${who}`,
            from: 'Sender 20 <sender20@example.com>',
            date_text: 'Tue 12/22/2026 23:39',
            text: `Hello,\n\nThis is the text of mail 20 for ${who}.`,
          },
          'mail',
        )
        await page.run(who, 'seen', { key: first })
        assert(!inbox[0].unread, 'still unread')
        await page.run(who, 'unread', { key: far })
        same(
          inbox.filter((m) => m.unread).map((m) => m.subject.split(' ')[1]),
          ['1', '2', '20'],
          'unread',
        )
        await page.run(who, 'archive', { key: inbox[4].key })
        await page.run(who, 'trash', { key: far })
        same(inbox.length, 38, 'left')
        same(
          server.user(who).archive.map((m) => m.subject),
          [`Subject 4 of ${who}`],
          'archive',
        )
        same(
          server.user(who).trash.map((m) => m.subject),
          [`Subject 20 of ${who}`],
          'trash',
        )
        await page.refused(page.run(who, 'trash', { key: far }), /not in Box .* any more/)
      })
    }
    await step('after a mail is gone, the next one has its own text', async () => {
      const [first, next] = server.user('en').inbox
      for (const m of [first, next]) {
        same((await page.run('en', 'read', { key: m.key })).text, m.body, m.subject)
        if (m === first) await page.run('en', 'trash', { key: m.key })
      }
    })
    await step('search gives only new results', async () => {
      const { messages } = await page.run('en', 'search', { text: 'mail 3', limit: 50 })
      same(messages.length, 11, 'results')
      same((await page.run('en', 'search', { text: 'no such words' })).messages, [], 'nothing')
      await page.run('en', 'read', { key: messages[4].key })
    })
    await step('the archive: list, search, and read what was found before', async () => {
      const { archive, inbox } = server.user('en')
      for (let i = 0; i < 30; i += 1) {
        archive.push({
          ...{ ...inbox[9], key: `AAQkADarchived${String(i).padStart(6, '0')}`, unread: false },
          ...{ subject: `Old plan ${i}`, body: `Text of old plan ${i}` },
        })
      }
      const keys = (list) => list.map((m) => m.key)
      const { messages } = await page.run('en', 'list', { folder: 'archive', limit: 30 })
      same(keys(messages), keys(archive.slice(0, 30)), 'archive')
      const only = await page.run('en', 'search', { text: 'mail', folder: 'archive' })
      same(keys(only.messages), keys(archive.slice(0, 1)), 'only there')
      const all = await page.run('en', 'search', { text: 'old plan 1', limit: 50 })
      same(all.messages.length, 11, 'in all folders')
      await page.run('en', 'list', { limit: 1 })
      const near = { text: 'old plan 1', subject: 'Old plan 17' }
      const read = (more) => page.run('en', 'read', { key: archive[18].key, ...more })
      const want = ['Old plan 17', 'Text of old plan 17']
      for (const place of [near, { folder: 'archive' }, { subject: near.subject }]) {
        await page.run('en', 'list', { limit: 1 })
        const { subject, text } = await read({ near: place })
        same([subject, text], want, JSON.stringify(place))
      }
    })
    await step('a page that searches in one folder goes on to all of them', async () => {
      const { inbox, archive } = server.user('tight')
      archive.push(...inbox.splice(6, 1))
      const { messages } = await page.run('tight', 'search', { text: 'mail 6' })
      same(
        messages.map((m) => m.key),
        [archive[0].key],
        'results',
      )
    })
    await step('a folder that is not there is not the inbox', async () => {
      await page.refused(page.run('de', 'list', { folder: 'junk' }), /did not open that folder/)
    })
    await step('an empty inbox does not make a search empty', async () => {
      const user = server.user('nl')
      user.archive.push(...user.inbox.splice(0))
      const { parts } = await page.run('nl', 'recent')
      same(
        parts.map(({ tab, complete, messages }) => [tab, complete, messages.length]),
        [
          ['focused', true, 0],
          ['other', true, 0],
        ],
        'both parts of the empty inbox',
      )
      const from = Date.now()
      const empty = await page.run('nl', 'list', { path: 'Postvak IN', limit: 30 })
      same(empty.messages, [], 'empty by name too')
      assert(Date.now() - from < 3000, 'waited for more mail despite the zero total')
      const { messages } = await page.run('nl', 'search', { text: 'mail 3', limit: 5 })
      same(messages.length, 5, 'results')
    })
    await step('an answer goes to the drafts, and nothing is sent', async () => {
      for (const [who, all, to] of [
        ['nl', false, ['sender9@example.com']],
        ['de', true, ['sender9@example.com', 'colleague@example.com']],
      ]) {
        const { inbox, archive, drafts } = server.user(who)
        const { key, subject } = [...inbox, ...archive].find(
          (m) => m.email === 'sender9@example.com',
        )
        const answer = mail(0, { to: [], subject: '' }).mail
        const job = { key, mail: answer, reply_all: all, near: { subject } }
        const signature = 'unknown'
        same(await page.run(who, 'draft', job), { done: true, to, signature }, 'answer')
        same([drafts[0].answers, drafts[0].subject], [key, `Re: ${subject}`], 'draft')
        asWritten(drafts[0].body)
        const saved = { key: drafts[0].key, near: { folder: 'drafts' } }
        asWritten((await page.run(who, 'read', saved)).text)
        await page.refused(page.run(who, 'send', job), /cannot do this/)
      }
      same(server.sends.length, 0, 'sent')
    })
    await step('an answer goes out only to the people who were named', async () => {
      const { inbox, archive } = server.user('en')
      const { key, subject } = [...inbox, ...archive].find((m) => m.email === 'sender9@example.com')
      const before = server.sends.length
      const job = (emails, all) => ({
        ...{ key, reply_all: all, near: { subject } },
        ...mail(0, { to: emails.map((email) => ({ email })), subject: '' }),
      })
      const wrong = job(['somebody@example.com'], false)
      await page.refused(
        page.run('en', 'send', wrong),
        /other people than you see.*Nothing was sent/,
      )
      await page.refused(page.run('en', 'send', job(['sender9@example.com'], true)), /other people/)
      same(server.sends.length, before, 'sent to others')
      const { done, to } = await page.run('en', 'send', job(['sender9@example.com'], false))
      same([done, to], [true, ['sender9@example.com']], 'answer')
      same(server.sends.length, before + 1, 'sent')
      same(
        [server.sends.at(-1).answers, server.sends.at(-1).to],
        [key, ['sender9@example.com']],
        'mail',
      )
      server.sends.length = before
    })
    await step('folders inside others: all of them, and only the one that is meant', async () => {
      const { folders } = await page.run('deep', 'folders')
      const inside = folders.filter((f) => f.depth > 0).map((f) => f.key)
      const customers = 'Postvak IN > Customers'
      same(
        inside,
        [customers, `${customers} > Halden Group`, `${customers} > Halden`, `${customers} > Years`],
        'folders inside others',
      )
      const { halden } = { halden: server.user('deep').nested.Halden }
      const { messages } = await page.run('deep', 'list', { path: 'halden' })
      same(
        messages.map((m) => m.key),
        halden.map((m) => m.key),
        'mail',
      )
      await page.run('deep', 'list', { limit: 1 })
      const near = { path: `${customers} > Halden` }
      const { text } = await page.run('deep', 'read', { key: halden[1].key, near })
      same(text, 'Text of order 1', 'text')
      const found = await page.run('deep', 'search', { text: 'order 2', path: 'Halden' })
      same(found.messages.length, 1, 'found')
      await page.refused(page.run('deep', 'list', { path: 'Hal' }), /There is no folder/)
    })
    await step('a draft gets the signature with its logo when the page has none', async () => {
      const { inbox, drafts } = server.user('deep')
      const data =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
      const signed = {
        signature: 'Best wishes,\nAlex\n\n[image: Logo]',
        picture: { name: 'Logo', type: 'image/png', width: 1, data },
      }
      for (const job of [
        mail(21),
        { key: inbox[4].key, mail: mail(0, { to: [], subject: '' }).mail },
      ]) {
        const { signature } = await page.run('deep', 'draft', { ...job, ...signed })
        same(signature, 'atrium', 'signature')
        await page.poll(async () => drafts[0].pictures?.length === 1 || drafts[0], 'the logo')
        const { body, pictures } = drafts[0]
        same(pictures, [['Logo', '1']], 'pictures')
        assert(
          /^Hello Jan,\s+Is 5 < 6\?\s+Yes & no\.\s+Best wishes,\s+Alex\s*(Old)?$/.test(body.trim()),
          `odd text: ${JSON.stringify(body)}`,
        )
      }
    })
    await step('a signature keeps its formatting, links and pictures', async () => {
      const { inbox, drafts } = server.user('deep')
      const data =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
      const picture = { name: 'signature-1', type: 'image/png', width: 1, data }
      const link = 'https://example.com/'
      const signed = {
        signature: 'Best wishes,\nAlex',
        formatted: [
          ['p', { style: 'margin:0;color:red' }, 'Best wishes,'],
          ['table', {}, ['tbody', {}, ['tr', {}, ['td', {}, ['b', {}, 'Alex']]]]],
          ['p', {}, ['a', { href: link }, '[image: signature-1]']],
          ['p', {}, '[image: signature-2]'],
        ],
        pictures: [
          { ...picture, link },
          { ...picture, name: 'signature-2' },
        ],
      }
      for (const job of [
        mail(23),
        { key: inbox[5].key, mail: mail(0, { to: [], subject: '' }).mail },
      ]) {
        const { signature } = await page.run('deep', 'draft', { ...job, ...signed })
        same(signature, 'atrium', 'signature')
        await page.poll(async () => drafts[0].pictures?.length === 2 || drafts[0], 'the pictures')
        const { body, pictures, links, fonts } = drafts[0]
        const sizes = [
          ['signature-1', '1'],
          ['signature-2', '1'],
        ]
        same([pictures, links, fonts], [sizes, [[link, true]], ['red']], 'formatting')
        assert(
          /^Hello Jan,\s+Is 5 < 6\?\s+Yes & no\.\s+Best wishes,\s+Alex\s*(Old)?$/.test(body.trim()),
          `odd text: ${JSON.stringify(body)}`,
        )
      }
    })
    await step('goes on by itself when the provider only asks which account', async () => {
      server.expire('deep')
      const { signature } = await page.run('deep', 'draft', mail(22))
      same([signature, server.user('deep').drafts[0].subject], ['none', 'Plan & <b> 22'], 'draft')
    })
    await step('wrong jobs and a mailbox without a sign-in are refused', async () => {
      await page.refused(page.run('nobody', 'list'), /signed out of Box nobody/)
      await page.refused(page.run('en', 'explode'), /cannot do this/)
      await page.refused(page.run('gone', 'list'), /not in Atrium any more/)
      const two = mail(12, { to: [{ email: 'a@example.com,b@example.com' }] })
      await page.refused(page.run('en', 'send', two), /cannot do this/)
      const file = mail(13, { files: [{ name: 'a/b', type: '', data: 'aGk=' }] })
      await page.refused(page.run('en', 'send', file), /cannot do this/)
    })
  },
)

const testArchive = jobPart(
  'archive',
  9361,
  { deep: { lang: 'nl', count: 12, tree: true, lazy: true } },
  [],
  async ({ page, server, step }) => {
    await step('a whole folder for the archive, which waits for everything else', async () => {
      const { nested, inbox } = server.user('deep')
      const path = 'Postvak IN > Customers > Years'
      const all = { path, limit: 5000, quiet: true }
      const { messages, complete } = await page.run('deep', 'list', all)
      same([messages.length, complete], [nested.Years.length, true], 'read')
      same(new Set(messages.map((m) => m.key)).size, nested.Years.length, 'different ones')
      const top = await page.run('deep', 'list', { ...all, limit: 20 })
      same([top.messages.length, top.complete], [20, false], 'only the top')
      const whole = await page.run('deep', 'list', { ...all, path: 'Postvak IN' })
      same([whole.messages.length, whole.complete], [inbox.length, true], 'the inbox')
      const slow = page.run('deep', 'list', all).then(
        (r) => r.complete,
        () => false,
      )
      const asked = page.run('deep', 'list', { limit: 1 })
      same((await asked).messages.length, 1, 'what somebody waits for')
      same(await slow, false, 'the archive gave way')
    })
    await step('a mail from the archive opens in its folder', async () => {
      const { key, subject } = server.user('deep').nested.Years[90]
      const open = ['deep', key, 'Postvak IN > Customers > Years', subject]
      await page.evaluate(`window.atrium.mailWebOpen(...${JSON.stringify(open)})`)
      await page.show('deep')
      await page.poll(async () => {
        for (const target of (await targets(9361)).filter((t) => t.url.includes('/mail/'))) {
          if (await inTarget(target, `document.body.innerText.includes('Text of letter 90')`)) {
            return true
          }
        }
        return 'no page with it'
      }, 'the mail')
      await page.evaluate('window.atrium.mailWebHide()')
    })
  },
)

// Outlook that hands its lists to the page in messages: Atrium takes them from there.
const testData = jobPart(
  'data',
  9362,
  {
    older: { lang: 'nl', count: 120, data: true },
    plain: { lang: 'nl', count: 12, tree: true, late: true },
    twice: { lang: 'en', count: 6, tree: true, data: true, twice: 'Subject 1 ', files: 'window' },
    data: { lang: 'nl', count: 60, tree: true, tabs: true, data: true, hover: true },
  },
  [],
  async ({ page, server, step }) => {
    const mailPages = async () => (await targets(9362)).filter((t) => t.url.includes('/mail/'))
    const whole = async (id, { key }, near) => {
      const from = Date.now()
      const answer = await page.run(id, 'read', { key, whole: true, ...(near && { near }) })
      return { ...answer, ms: Date.now() - from }
    }
    /** What Outlook loads for every mail in the imitation. */
    const checkWhole = ({ subject, parts }, mail) => {
      same([subject, parts.length], [mail.subject, 2], 'the conversation')
      const [first, last] = parts
      same([first.from.email, first.files], ['colleague@example.com', []], 'the first mail')
      same(last.from, { name: mail.from, email: mail.email }, 'the sender')
      same(last.to, [{ name: 'Me', email: 'me@example.com' }], 'who got it')
      same(last.date - first.date, 86_400_000, 'the order')
      const report = { name: 'report.pdf', type: 'application/pdf', size: 1200 }
      same(last.files, [report], 'the files without the picture in the text')
      for (const part of ['<script', 'https://pictures.example.com/', 'cid:logo.png', mail.body])
        assert(last.html.includes(part), `no ${part} in ${last.html}`)
    }
    await step('a whole conversation from the page that is awake', async () => {
      const mail = server.user('data').inbox[1]
      const first = await whole('data', mail)
      checkWhole(first, mail)
      const again = await whole('data', mail)
      checkWhole(again, mail)
      same((await mailPages()).length, 1, 'pages')
      return `${first.ms} ms, and again in ${again.ms} ms`
    })
    await step('a mail in the other part of the inbox, and back to the first part', async () => {
      const { inbox, trash } = server.user('data')
      const near = { tab: 'other' }
      const mail = inbox[2]
      const first = await whole('data', mail, near)
      checkWhole(first, mail)
      const put = [inbox[5], inbox[6], inbox[8]]
      const keys = put.map(({ key, other }) => ({
        key,
        near: { tab: other ? 'other' : 'focused' },
      }))
      const from = Date.now()
      const { done, left } = await page.run('data', 'trash', { keys })
      const ms = Date.now() - from
      same([done.length, left], [3, []], 'the answer')
      assert(
        put.every((m) => trash.includes(m)),
        'not all are thrown away',
      )
      const pages = await mailPages()
      same(pages.length, 1, 'pages')
      const selected = `document.querySelector('[role=tab][aria-selected=true]').innerText`
      await page.poll(
        async () => /Prioriteit/.test(await inTarget(pages[0], selected)) || 'the other part',
        'the first part',
      )
      return `${first.ms} ms, 3 thrown away in ${ms} ms`
    })
    await step('the same from the hidden page, while somebody looks at the other', async () => {
      const mail = server.user('data').inbox[3]
      await page.show('data')
      const first = await whole('data', mail)
      checkWhole(first, mail)
      const next = await whole('data', server.user('data').inbox[4])
      checkWhole(next, server.user('data').inbox[4])
      const sent = server.user('data').sent[0]
      checkWhole(await whole('data', sent, { path: 'Verzonden items' }), sent)
      await page.evaluate('window.atrium.mailWebHide()')
      const old = server.user('data').nested.Years[90]
      const deep = await whole('data', old, { path: 'Postvak IN > Customers > Years' })
      checkWhole(deep, old)
      return `${first.ms} ms with a new page, then ${next.ms} ms, from a folder ${deep.ms} ms`
    })
    await step('older sent conversations reuse the hidden list', async () => {
      const { sent, inbox } = server.user('older')
      sent.splice(0, sent.length, ...inbox.splice(0))
      const list = async (limit) => {
        const { messages } = await page.run('older', 'list', { folder: 'sent', limit })
        same(
          messages.map((m) => m.key),
          sent.slice(0, limit).map((m) => m.key),
          'sent order',
        )
      }
      await page.run('older', 'folders')
      await list(100)
      const target = (await mailPages()).find((t) => t.url.endsWith('/mail/sentitems'))
      await inTarget(target, 'window.kept = true')
      const first = await whole('older', sent[33], { folder: 'sent' })
      checkWhole(first, sent[33])
      const next = await whole('older', sent[60], { path: 'Verzonden items' })
      checkWhole(next, sent[60])
      // A background check of another mailbox yields to the next click, then still finishes.
      const [checked] = await Promise.all([
        page.run('twice', 'folders', { quiet: true }),
        list(30).then(async () => {
          assert(await inTarget(target, 'window.kept'), 'reloaded Sent Items')
        }),
      ])
      assert(checked.folders.length > 0, 'the background job was lost')
      return `${first.ms} ms, then ${next.ms} ms`
    })
    await step('several mails at once, in view and far below', async () => {
      const { inbox, trash } = server.user('data')
      const near = inbox.filter((m) => !m.other)
      const keys = [near[2], near[30], near[4]].map(({ key }) => ({ key }))
      const from = Date.now()
      const { done, left, error } = await page.run('data', 'trash', { keys })
      const ms = Date.now() - from
      same([done.length, left, error ?? ''], [3, [], ''], 'the answer')
      assert(
        done.every((key) => trash.some((m) => m.key === key)),
        'not all are thrown away',
      )
      const gone = { key: 'AAQkADgone0000000000000000' }
      const some = [gone, { key: near[5].key }]
      const half = await page.run('data', 'trash', { keys: some })
      same([half.done, half.left], [[near[5].key], [gone.key]], 'half of it')
      assert(/is not in .* any more/.test(half.error), `odd error: ${half.error}`)
      return `3 in ${ms} ms`
    })
    const years = { path: 'Postvak IN > Customers > Years', limit: 5000, quiet: true }
    const keys = (list) => list.map((m) => m.key)
    await step('a long folder comes from what Outlook loaded, in order', async () => {
      const { nested } = server.user('data')
      nested.Years[100].files = [{ name: 'plan.pdf' }]
      const from = Date.now()
      const { messages, complete } = await page.run('data', 'list', years)
      same([keys(messages), complete], [keys(nested.Years), true], 'the whole folder')
      const { from: who, date, files } = messages[100]
      const at = new Date(2026, 11, 22, 23, 59, 27).getTime()
      same([who, date, files], ['Sender 0 <sender0@example.com>', at, true], 'exactly')
      same(messages[99].files, false, 'without files')
      return `${messages.length} mails in ${Date.now() - from} ms`
    })
    await step('both parts of the inbox, each with its own mail', async () => {
      const { inbox } = server.user('data')
      const { messages, complete } = await page.run('data', 'list', {
        ...years,
        path: 'Postvak IN',
      })
      const want = [...inbox.filter((m) => !m.other), ...inbox.filter((m) => m.other)]
      same([keys(messages), complete], [keys(want), true], 'the inbox')
    })
    await step('a mail that was put away is not in the next list', async () => {
      const { inbox } = server.user('data')
      const far = inbox.filter((m) => !m.other).at(-2)
      await page.run('data', 'trash', { key: far.key })
      assert(!inbox.includes(far), 'it is still there')
      const { messages } = await page.run('data', 'list', { limit: 100 })
      same(keys(messages).toSorted(), keys(inbox).toSorted(), 'the inbox')
    })
    const text = (file) => Buffer.from(file.data, 'base64').toString()
    await step('the pictures inside a mail', async () => {
      const { inbox } = server.user('data')
      const { pictures } = await page.run('data', 'pictures', { key: inbox[1].key })
      const want = [{ cid: 'logo.png@01DB', type: 'image/png', data: LOGO }]
      same(pictures, want, 'the pictures')
    })
    await step('a file of a mail, and nothing stays behind', async () => {
      const { inbox } = server.user('data')
      const left = () => readdirSync(tmpdir()).filter((n) => n.startsWith('atrium-file-')).length
      const before = left()
      const from = Date.now()
      const first = await page.run('data', 'file', { key: inbox[1].key, name: 'report.pdf' })
      const ms = Date.now() - from
      same([first.name, first.type], ['report.pdf', 'application/pdf'], 'the file')
      same(text(first), `%PDF of ${inbox[1].key}`, 'what is in it')
      await page.show('data')
      const next = await page.run('data', 'file', { key: inbox[4].key, name: 'report.pdf' })
      same(text(next), `%PDF of ${inbox[4].key}`, 'the same from the hidden page')
      await page.evaluate('window.atrium.mailWebHide()')
      same(left(), before, 'files on the disk')
      const other = { key: inbox[1].key, name: 'x.pdf' }
      await page.refused(page.run('data', 'file', other), /does not show that file/)
      return `${ms} ms`
    })
    await step('a file in a window of its own, and never one of two', async () => {
      const { inbox } = server.user('twice')
      const ask = ({ key }) => page.run('twice', 'file', { key, name: 'report.pdf' })
      same(text(await ask(inbox[2])), `%PDF of ${inbox[2].key}`, 'the file')
      await page.refused(ask(inbox[1]), /several files/)
    })
    await step('to a folder inside others, and back to the inbox', async () => {
      const { inbox, nested, sent } = server.user('data')
      const near = inbox.filter((m) => !m.other)
      const some = [near[1], near[3]]
      const keys = some.map(({ key }) => ({ key }))
      const to = 'Postvak IN > Customers > Halden'
      const from = Date.now()
      const { done, left, error } = await page.run('data', 'move', { keys, to })
      const ms = Date.now() - from
      same([done.length, left, error ?? ''], [2, [], ''], 'the answer')
      assert(
        some.every((m) => nested.Halden.includes(m) && !inbox.includes(m)),
        'not all are in the folder',
      )
      same(nested['Halden Group'].length, 1, 'the folder with almost the same name')
      const back = { key: some[0].key, near: { path: to }, folder: 'inbox' }
      await page.run('data', 'move', back)
      assert(inbox.includes(some[0]), 'it is not back')
      await page.run('data', 'move', { key: some[1].key, near: { path: to }, to })
      assert(nested.Halden.includes(some[1]), 'it left the folder that it was in already')
      // From another folder, where the inbox can be chosen as well: opening it must not do that.
      const years = 'Postvak IN > Customers > Years'
      await page.run('data', 'move', { key: some[1].key, near: { path: to }, to: years })
      assert(nested.Years.includes(some[1]), 'it is not in the other folder')
      await page.run('data', 'move', { key: some[1].key, near: { path: years }, to })
      assert(nested.Halden.includes(some[1]), 'it is not back in the first folder')
      const all = () => JSON.stringify([inbox, nested, sent].map((l) => JSON.stringify(l).length))
      const before = all()
      const vague = { key: near[5].key, to: 'Halden' }
      await page.refused(page.run('data', 'move', vague), /no folder “Halden”/)
      same(all(), before, 'mail moved after all')
      return `2 in ${ms} ms`
    })
    await step('what a search found goes to a folder and to the archive', async () => {
      const { inbox, nested, archive } = server.user('data')
      const some = inbox.filter((m) => !m.other).slice(8, 10)
      const near = ({ subject }) => ({ text: subject })
      const from = Date.now()
      const to = 'Postvak IN > Customers > Halden'
      await page.run('data', 'move', { key: some[0].key, near: near(some[0]), to })
      const ms = Date.now() - from
      assert(nested.Halden.includes(some[0]) && !inbox.includes(some[0]), 'it is not in the folder')
      await page.run('data', 'move', { key: some[0].key, near: near(some[0]), folder: 'inbox' })
      assert(inbox.includes(some[0]), 'it is not back')
      await page.run('data', 'archive', { key: some[1].key, near: near(some[1]) })
      assert(archive.includes(some[1]) && !inbox.includes(some[1]), 'it is not in the archive')
      return `${ms} ms`
    })
    await step('a flag on and off, without opening the mail', async () => {
      const { inbox } = server.user('data')
      const near = inbox.filter((m) => !m.other)
      const starred = async () => {
        const { messages } = await page.run('data', 'list', { limit: 100 })
        return messages.filter((m) => m.starred).map((m) => m.key)
      }
      same(await starred(), [], 'flags at the start')
      const some = [near[0], near[2], inbox.find((m) => m.other), near[30]]
      const unread = some.map((m) => m.unread)
      const keys = some.map(({ key }) => ({ key }))
      const from = Date.now()
      const { left, error } = await page.run('data', 'star', { keys })
      const ms = Date.now() - from
      same([left, error ?? ''], [[], ''], 'the answer')
      const flagged = inbox.filter((m) => m.starred).map((m) => m.key)
      same(flagged.toSorted(), some.map((m) => m.key).toSorted(), 'flags in Outlook')
      same((await starred()).toSorted(), flagged.toSorted(), 'flags in the list')
      const again = await page.run('data', 'star', { key: near[0].key })
      assert(again.done && near[0].starred, 'a second time takes it away')
      await page.run('data', 'unstar', { keys })
      assert(!inbox.some((m) => m.starred), 'a flag is left')
      same(JSON.stringify(some.map((m) => m.unread)), JSON.stringify(unread), 'read or not')
      return `4 in ${ms} ms`
    })
    await step('to junk and back', async () => {
      const { inbox, junk } = server.user('data')
      const mail = inbox.filter((m) => !m.other)[2]
      await page.run('data', 'move', { key: mail.key, folder: 'junk' })
      assert(junk.includes(mail) && !inbox.includes(mail), 'it is not with the junk')
      const back = { key: mail.key, near: { folder: 'junk' }, folder: 'inbox' }
      await page.run('data', 'move', back)
      assert(inbox.includes(mail) && !junk.includes(mail), 'it is not back')
    })
    await step('a mail opens with an answer, and never over another one', async () => {
      const { inbox } = server.user('data')
      const open = (m, how) =>
        page.evaluate(
          `window.atrium.mailWebOpen(...${JSON.stringify(['data', m.key, '', m.subject, how])})`,
        )
      const written = async () => {
        for (const target of await mailPages()) {
          const subject = await inTarget(
            target,
            `[...document.querySelectorAll('input[maxlength="255"]')].map((i) => i.value).join()`,
          )
          if (subject) return subject
        }
        return ''
      }
      await page.show('data')
      await open(inbox[1], 'forward')
      const want = `Fw: ${inbox[1].subject}`
      await page.poll(async () => (await written()) === want || (await written()), 'the forward')
      await open(inbox[4], 'reply')
      await sleep(2500)
      same(await written(), want, 'what somebody is writing')
      await page.evaluate('window.atrium.mailWebHide()')
    })
    await step('a whole mail from the page itself, without what Outlook loaded', async () => {
      const { inbox } = server.user('plain')
      const check = ({ subject, parts }, mail) => {
        same([subject, parts.length], [mail.subject, 1], 'the mail')
        same(parts[0].from, { name: mail.from, email: mail.email }, 'the sender')
        same(new Date(parts[0].date).getDate(), 22, 'the day')
        assert(parts[0].html.includes(`<div>${mail.body.split('\n').at(-1)}</div>`), parts[0].html)
        same(parts[0].text.replace(/\n+/g, '\n'), mail.body.replace(/\n+/g, '\n'), 'the text')
        const late = parts[0].html.slice(parts[0].html.indexOf('<a '))
        assert(late.includes('late.png') && !/<div|display/.test(late), `hidden: ${late}`)
      }
      await page.show('plain')
      await page.until('plain', 'ready')
      const hidden = await whole('plain', inbox[1])
      check(hidden, inbox[1])
      await page.evaluate('window.atrium.mailWebHide()')
      const awake = await whole('plain', inbox[3])
      check(awake, inbox[3])
      const again = await whole('plain', inbox[3])
      check(again, inbox[3])
      return `hidden ${hidden.ms} ms, awake ${awake.ms} ms, again ${again.ms} ms`
    })
  },
)

const testGmail = jobPart(
  'gmail',
  9354,
  { gmail: { lang: 'nl', count: 12 } },
  [],
  async ({ page, server, step, last }) => {
    await step('Gmail: list, search, read, mark, archive, trash, send and draft', async () => {
      const { inbox, archive, trash, drafts } = server.user('gmail')
      const { messages } = await page.run('gmail', 'list', { limit: 10 })
      same(
        messages[1],
        {
          ...{ key: inbox[1].key, from: 'Sender 1 <sender1@example.com>' },
          ...{ subject: 'Subject 1 of gmail', snippet: 'First words of mail 1' },
          ...{ date_text: '22 dec 2026, 10:33' },
          ...{ date: new Date(2026, 11, 22, 10, 33).getTime(), unread: true },
        },
        'message',
      )
      same(messages.length, 10, 'messages')
      const found = await page.run('gmail', 'search', { text: 'Subject 11' })
      same(
        found.messages.map((m) => m.subject),
        ['Subject 11 of gmail'],
        'results',
      )
      const read = await page.run('gmail', 'read', { key: inbox[6].key })
      same(
        [read.subject, read.from, read.text.split('\n').at(-1)],
        [
          'Subject 6 of gmail',
          'Sender 6 <sender6@example.com>',
          'This is the text of mail 6 for gmail.',
        ],
        'mail',
      )
      await page.run('gmail', 'seen', { key: inbox[0].key })
      assert(!inbox[0].unread, 'still unread')
      await page.run('gmail', 'unread', { key: inbox[7].key })
      assert(inbox[7].unread, 'still read')
      await page.run('gmail', 'archive', { key: inbox[3].key })
      await page.run('gmail', 'trash', { key: inbox[3].key })
      same([archive.length, trash.length, inbox.length], [1, 1, 10], 'moved')
      const people = { cc: [{ email: 'c@example.com' }] }
      await page.run('gmail', 'send', mail(10, people))
      same([last().subject, last().cc], ['Plan & <b> 10', ['c@example.com']], 'sent')
      const sent = server.sends.length
      const old = await page.run('gmail', 'list', { folder: 'archive' })
      same(
        old.messages.map((m) => m.key),
        archive.map((m) => m.key),
        'the archive',
      )
      const answer = mail(0, { to: [], subject: '' }).mail
      const to = await page.run('gmail', 'draft', { key: archive[0].key, mail: answer })
      same([to.done, to.to], [true, [archive[0].email]], 'answer')
      same(drafts[0].answers, archive[0].key, 'the mail it answers')
      await page.run('gmail', 'draft', mail(11))
      assert(
        drafts.some((d) => d.subject === 'Plan & <b> 11'),
        'no draft',
      )
      same(server.sends.length, sent, 'sent')
    })
  },
)

// What the one inbox of Atrium gets from the pages, and how it opens a message in them.
const testInbox = jobPart(
  'inbox',
  9359,
  { tabs: { lang: 'nl', tabs: true, count: 12 }, gmail: { lang: 'nl', count: 12 }, last: {} },
  [],
  async ({ page, server, step }) => {
    const told = (id, tab, words) =>
      page.evaluate(
        `window.recent.some((r) => r.id === ${inCode(id)} && r.tab === ${inCode(tab)} && r.messages.some((m) => m.subject === ${inCode(words)} && m.date))`,
      )
    const clear = () => page.evaluate('window.recent.length = 0')
    const keys = (id, tab) =>
      page.evaluate(
        `window.recent.findLast((r) => r.id === ${inCode(id)} && r.tab === ${inCode(tab)})`,
      )
    await step('sleeping mailboxes tell both parts of the inbox', async () => {
      await clear()
      await page.evaluate('window.atrium.mailWebCheck()')
      await page.poll(() => told('tabs', 'other', 'Subject 11 of tabs'), 'the other part', 40_000)
      await page.poll(() => told('gmail', '', 'Subject 11 of gmail'), 'Gmail', 40_000)
      const want = (other) =>
        server
          .user('tabs')
          .inbox.filter((m) => m.other === other)
          .map((m) => m.key)
      for (const [tab, other] of [
        ['focused', false],
        ['other', true],
      ]) {
        const part = await keys('tabs', tab)
        same([part.complete, part.messages.map((m) => m.key)], [true, want(other)], tab)
      }
    })
    await step('a message opens in a page that slept', async () => {
      const { key } = server.user('tabs').inbox[7]
      await page.evaluate(`window.atrium.mailWebOpen('tabs', ${JSON.stringify(key)})`)
      await page.show('tabs')
      await page.poll(async () => {
        const target = (await targets(9359)).find((t) => t.url.includes(encodeURIComponent(key)))
        return target
          ? inTarget(target, `document.body.innerText.includes('text of mail 7 for tabs')`)
          : 'no page with it'
      }, 'the mail')
    })
    await step('and in the page that is open, without loading it again', async () => {
      const [, , , , next] = server.user('tabs').inbox
      const target = (await targets(9359)).find((t) => t.url.includes('/mail/inbox/id/'))
      await inTarget(target, `window.same = true`)
      await page.evaluate(`window.atrium.mailWebOpen('tabs', ${JSON.stringify(next.key)})`)
      await page.poll(
        () =>
          inTarget(
            target,
            `window.same === true && document.body.innerText.includes('text of mail 4 for tabs')`,
          ),
        'the mail',
      )
    })
    await step('new mail in a page that is awake but out of sight', async () => {
      const { inbox } = server.user('tabs')
      await page.evaluate('window.atrium.mailWebHide()')
      await sleep(3000) // the first look out of sight is over
      await clear()
      const from = Date.now()
      inbox.unshift({ ...inbox[0], key: 'AAQkADunseen0000000000', subject: 'Unseen', unread: true })
      await page.poll(() => told('tabs', 'focused', 'Unseen'), 'the new mail', 45_000)
      const took = Date.now() - from
      inbox.shift()
      await page.show('tabs')
      assert(took < 15_000, `it took ${took} ms`)
      return `${took} ms`
    })
    await step('the open page tells what came in, but not what a search shows', async () => {
      const { inbox } = server.user('tabs')
      const target = (await targets(9359)).find((t) => t.url.includes('/mail/inbox/id/'))
      await clear()
      inbox.unshift({ ...inbox[0], key: 'AAQkADfresh00000000000', subject: 'Fresh', unread: true })
      await page.poll(() => told('tabs', 'focused', 'Fresh'), 'the new mail', 20_000)
      await clear()
      await inTarget(
        target,
        `(() => { const f = document.querySelector('#topSearchInput'); f.value = 'mail 3'; f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })) })()`,
      )
      await sleep(9500) // two looks and a bit
      same(await page.evaluate('window.recent.length'), 0, 'lists while searching')
    })
    await step('the last mail that goes, and an empty inbox', async () => {
      const { inbox } = server.user('tabs')
      const target = (await targets(9359)).find((t) => t.url.includes('/mail/inbox/id/'))
      await inTarget(target, `document.querySelector('[role=treeitem]').click()`)
      const shows = async (tab, count) => {
        const part = await keys('tabs', tab)
        return (part?.complete && part.messages.length === count) || part
      }
      // Few enough to be in view in a small window too.
      const part = (other) => inbox.filter((m) => !!m.other === other).slice(0, 3)
      inbox.splice(0, inbox.length, ...part(false), ...part(true))
      await page.poll(() => shows('focused', 3), 'three mails', 20_000)
      inbox.splice(2, 1)
      await page.poll(() => shows('focused', 2), 'one mail less', 20_000)
      inbox.splice(0, inbox.length, ...inbox.filter((m) => m.other))
      await page.poll(() => shows('focused', 0), 'an empty part', 30_000)
    })
    await step('a page at another folder does not keep its inbox old', async () => {
      const { inbox } = server.user('tabs')
      inbox.splice(0, 1)
      await page.evaluate('window.atrium.mailWebCheck()')
      await page.poll(
        async () => (await keys('tabs', 'other'))?.messages.length === inbox.length,
        'the part that nobody looks at',
        60_000,
      )
    })
  },
)

// New mail in the part of the inbox that is not open: the page counts it, and does not list it.
const testOther = jobPart(
  'other',
  9363,
  { a: { lang: 'nl', tabs: true, count: 12 }, b: { lang: 'nl', tabs: true, count: 12 } },
  [],
  async ({ page, server, step }) => {
    const port = 9363
    const told = (id, tab, subject) =>
      page.evaluate(
        `window.recent.some((r) => r.id === '${id}' && r.tab === '${tab}' && r.messages.some((m) => m.subject === '${subject}'))`,
      )
    let made = 0
    const arrives = (id, subject, other) => {
      const { inbox } = server.user(id)
      made += 1
      const key = `AAQkADarrives${String(made).padStart(10, '0')}`
      inbox.unshift({ ...inbox[0], key, subject, other, unread: true })
    }
    /** The part that is open in the page on the screen, or in the only one with two parts. */
    const open = async (id) => {
      for (const target of await targets(port)) {
        const [who, tab] = await inTarget(
          target,
          `[document.documentElement.innerHTML.includes(' of ${id}'), document.querySelector('[role=tab][aria-selected=true]')?.textContent]`,
        )
        if (who) return tab
      }
      return null
    }
    /** How many pages there were at most while something was done. */
    const most = async (task) => {
      let count = 0
      let busy = true
      const watch = (async () => {
        while (busy) {
          count = Math.max(count, (await targets(port)).length)
          await sleep(100)
        }
      })()
      try {
        return [await task(), count]
      } finally {
        busy = false
        await watch
      }
    }
    const until = async (id, subject, ms) => {
      const from = Date.now()
      await page.poll(() => told(id, 'other', subject), `${subject} in the other part`, ms)
      return Date.now() - from
    }
    let hidden = 0
    await step('the first check reads both parts', async () => {
      await page.sync([box('a'), box('b')], { awake: 2, checkMinutes: 30 })
      for (const id of ['a', 'b']) {
        await page.show(id)
        await page.until(id, 'ready')
        await page.poll(() => told(id, 'other', `Subject 11 of ${id}`), id, 60_000)
      }
      await page.poll(async () => (await targets(port)).length === 2, 'the hidden page to go')
      await sleep(5000) // the count of before is known
    })
    await step('while somebody looks at the first part, which stays open', async () => {
      arrives('b', 'Seen from b', true)
      const took = await until('b', 'Seen from b', 40_000)
      same(await open('b'), 'Prioriteit', 'the part that is open')
      return `${took} ms`
    })
    await step('mail that is in the list opens no other page', async () => {
      await page.show('a')
      await page.poll(async () => (await targets(port)).length === 2, 'the hidden page to go')
      await sleep(5000)
      const [, count] = await most(async () => {
        arrives('a', 'In the list', false)
        await page.poll(() => told('a', 'focused', 'In the list'), 'the new mail')
        await sleep(9000)
      })
      same(count, 2, 'pages')
      await page.evaluate('window.atrium.mailWebHide()')
      hidden = Date.now()
    })
    await step('out of sight the page itself looks, and goes back', async () => {
      await sleep(Math.max(0, hidden + 62_000 - Date.now())) // somebody left it a minute ago
      const { unread } = await page.state('a')
      arrives('a', 'Out of sight', true)
      // This page asks for its mail by a timer, which Chromium lets go once a minute out of sight.
      await page.poll(async () => (await page.state('a')).unread > unread, 'the count', 75_000)
      const [took, count] = await most(() => until('a', 'Out of sight', 20_000))
      same(count, 2, 'pages')
      await page.poll(async () => (await open('a')) === 'Prioriteit', 'the first part')
      return `${took} ms`
    })
    await step('somebody who comes back halfway sees the first part', async () => {
      await sleep(5000)
      arrives('a', 'Halfway', true)
      await page.poll(async () => (await open('a')) === 'Overige', 'the other part', 90_000)
      await page.show('a')
      await page.poll(async () => (await open('a')) === 'Prioriteit', 'the first part', 6000)
      await sleep(2000)
      same(await open('a'), 'Prioriteit', 'the part that is open')
    })
    await step('somebody who asks gets both parts right away', async () => {
      await page.show('b')
      arrives('a', 'Asked for', true)
      const from = Date.now()
      const { parts } = await page.run('a', 'recent')
      const took = Date.now() - from
      same(
        parts.map((part) => part.tab),
        ['focused', 'other'],
        'parts',
      )
      assert(
        parts[1].messages.some((m) => m.subject === 'Asked for' && m.unread),
        'the new mail is missing',
      )
      return `${took} ms`
    })
  },
)

// Pages that open before somebody asks for them, and what that saves with a slow web mail.
async function testAhead(display) {
  const port = 9360
  const slow = { hover: true, tabs: true, count: 12, wait: 2000 }
  const app = await start('ahead', port, display, { a: slow, b: slow, c: slow })
  const { server, step } = app
  const sent = server.user('b').sent
  for (let i = 1; i < 105; i++)
    sent.push({ ...sent[0], key: sent[0].key + i, subject: `Sent ${i}`, body: `Letter ${i}` })
  let page = await app.open()
  const boxes = ['a', 'b', 'c'].map((id) => box(id))
  const timed = async (fn) => {
    const from = Date.now()
    await fn()
    return Date.now() - from
  }
  const drawn = (target) => inTarget(target, `document.querySelectorAll('[role=option]').length`)
  try {
    await page.sync(boxes, { awake: 1, checkMinutes: 0 })
    for (const { id } of boxes) {
      await page.show(id)
      await page.signIn(id)
      await page.until(id, 'ready')
    }
    await page.close()
    page = await app.open()
    await step('after a start the pages open by themselves, as many as may stay', async () => {
      await page.sync(boxes, { awake: 2, checkMinutes: 30 })
      let most = 0
      await page.poll(
        async () => {
          most = Math.max(most, (await targets(port)).length)
          const told = await page.evaluate(
            `[...new Set(window.recent.filter((r) => r.complete).map((r) => r.id + ' ' + r.tab))].sort()`,
          )
          return told.length === 6 || told
        },
        'both parts of all inboxes',
        50_000,
      )
      await page.poll(async () => (await targets(port)).length === 2, 'the hidden page to go')
      assert(most <= 3, `${most} pages at once`)
      for (const id of ['a', 'b']) same((await page.state(id)).status, 'ready', id)
      same((await page.state('c')).status, 'asleep', 'c')
      for (const target of await targets(port)) {
        assert((await drawn(target)) > 0, 'an empty list')
        assert(!(await inTarget(target, 'document.hasFocus()')), 'the page took the keyboard')
        await inTarget(target, 'window.same = true')
      }
    })
    await step('such a page is there at once, and one that sleeps is not', async () => {
      const visible = async () => {
        for (const target of await targets(port))
          if (
            (await inTarget(
              target,
              `document.visibilityState === 'visible' && innerWidth > 800`,
            )) &&
            (await drawn(target)) > 0
          )
            return inTarget(target, 'window.same === true')
        return null
      }
      const until = async (same) => {
        while ((await visible()) !== same) await sleep(20)
      }
      const warm = await timed(async () => {
        await page.show('a')
        await until(true)
      })
      await page.evaluate('window.atrium.mailWebHide()')
      assert(warm < 1000, `${warm} ms`)
      return `${warm} ms`
    })
    await step('listing Sent Items leaves both inboxes open', async () => {
      const start = Date.now()
      const { messages } = await page.run('b', 'list', { folder: 'sent', limit: 30 })
      const ms = Date.now() - start
      same(
        messages.map((m) => m.key),
        sent.slice(0, 30).map((m) => m.key),
        'sent mail',
      )
      const pages = await targets(port)
      for (const target of pages) {
        const inbox = await inTarget(
          target,
          `window.same && document.querySelector('[role=treeitem][aria-selected=true]')?.title.startsWith('Inbox')`,
        )
        assert(inbox, `another page or folder after ${ms} ms`)
      }
      same(pages.length, 2, 'pages')
      return `${ms} ms`
    })
    await step('refreshing Sent Items by path keeps older mail in the archive', async () => {
      const { messages, complete } = await page.run('b', 'list', {
        path: 'Sent Items',
        check: true,
        limit: 100,
      })
      same(
        messages.map((m) => m.key),
        sent.slice(0, 100).map((m) => m.key),
        'sent mail',
      )
      same(complete, false, 'more mail remains')
      same((await targets(port)).length, 2, 'pages')
    })
    await step('open different mails in Sent Items from an idle inbox', async () => {
      const times = []
      for (const { key, subject, body } of sent.slice(3, 9)) {
        const start = Date.now()
        const result = await page.run('b', 'read', {
          key,
          whole: true,
          near: { path: 'Sent Items', subject },
        })
        times.push(Date.now() - start)
        same([result.subject, result.parts.at(-1)?.text], [subject, body], 'opened mail')
        assert(result.parts.at(-1).html.includes(body), 'another mail in the reading pane')
      }
      const pages = await targets(port)
      same(pages.length, 2, 'no extra Outlook page')
      for (const target of pages) {
        const inbox = await inTarget(
          target,
          `window.same && document.querySelector('[role=treeitem][aria-selected=true]')?.title.startsWith('Inbox')`,
        )
        assert(inbox, 'did not return to the inbox')
      }
      const first = times.shift()
      return `first ${first} ms, median of the next five ${times.sort((a, b) => a - b)[2]} ms`
    })
    await step('a search there needs no other page, and leaves the inbox as it was', async () => {
      let most = 0
      let busy = true
      const watch = (async () => {
        while (busy) {
          most = Math.max(most, (await targets(port)).length)
          await sleep(50)
        }
      })()
      let found
      const ms = await timed(async () => {
        found = await page.run('b', 'search', { text: 'mail 1' })
      })
      busy = false
      await watch
      same([found.messages.length, most], [3, 2], 'results and pages')
      for (const target of await targets(port)) {
        const [at, field] = await inTarget(
          target,
          `[document.querySelector('[role=treeitem][aria-selected=true]')?.title ?? '', document.querySelector('#topSearchInput').value]`,
        )
        assert(/^Inbox/.test(at) && !field, `it shows ${at} and ${field}`)
        assert(!(await inTarget(target, 'document.hasFocus()')), 'the page took the keyboard')
      }
      return `${ms} ms`
    })
    await step('a mail goes to the trash there without another page', async () => {
      const { inbox, trash } = server.user('b')
      const { key } = inbox[3]
      let most = 0
      let busy = true
      const watch = (async () => {
        while (busy) {
          most = Math.max(most, (await targets(port)).length)
          await sleep(50)
        }
      })()
      const warm = await timed(() => page.run('b', 'trash', { key }))
      busy = false
      await watch
      same([trash[0]?.key, inbox.length, most], [key, 11, 2], 'trash, inbox and pages')
      const other = server.user('c')
      const cold = await timed(() => page.run('c', 'trash', { key: other.inbox[3].key }))
      same(other.inbox.length, 11, 'inbox of the one that sleeps')
      assert(warm < cold, `${warm} ms, and ${cold} ms asleep`)
      return `${warm} ms; ${cold} ms in one that sleeps`
    })
    await step('what is not in its list goes the long way', async () => {
      const { inbox } = server.user('b')
      const mail = inbox.find((m) => m.other)
      const { length } = inbox
      await page.run('b', 'trash', { key: mail.key })
      same([inbox.includes(mail), inbox.length], [false, length - 1], 'inbox')
    })
    for (const count of [0, 4]) {
      await step(
        `a page stuck at ${count} sent mails switches to another page promptly`,
        async () => {
          // Leave the hidden page in a different mailbox so the stalled page really gets tried.
          await page.run('c', 'folders')
          for (const target of await targets(port)) {
            if (await inTarget(target, 'window.same === true'))
              await inTarget(target, `window.partialSent = ${count}`)
          }
          const start = Date.now()
          const { messages } = await page.run('b', 'list', { folder: 'sent', limit: 30 })
          const ms = Date.now() - start
          same(
            messages.map((m) => m.key),
            sent.slice(0, 30).map((m) => m.key),
            'sent mail',
          )
          assert(ms < 8000, `waited ${ms} ms for a stalled list`)
          return `${ms} ms`
        },
      )
    }
    await step('a window that is not drawn: the hidden page reads the inbox', async () => {
      let dark
      for (const target of await targets(port))
        if (await inTarget(target, `document.body.innerHTML.includes(' of b')`)) dark = target
      assert(dark, 'no page of b')
      await stopDrawing(dark)
      await page.evaluate('window.recent.length = 0')
      const { inbox } = server.user('b')
      inbox.unshift({
        ...{ ...inbox[0], key: 'AAQkADdark000000000000', subject: 'In the dark' },
        ...{ other: true, unread: true },
      })
      const lists = () => page.evaluate(`window.recent.filter((r) => r.id === 'b')`)
      // Out of sight the page itself can take a minute to count it, see `other`.
      await page.evaluate('window.atrium.mailWebCheck()')
      await page.poll(
        async () =>
          (await lists()).some(
            (r) => r.tab === 'other' && r.messages.some((m) => m.subject === 'In the dark'),
          ),
        'the new mail',
        60_000,
      )
      await sleep(3000)
      const empty = (await lists()).filter((r) => r.messages.length === 0)
      same(empty, [], 'lists that say that there is no mail')
    })
    await step('pointing at one that sleeps opens it while there is room', async () => {
      const soon = (id) => page.evaluate(`window.atrium.mailWebSoon('${id}')`)
      await soon('c')
      await sleep(1000)
      same((await page.state('c')).status, 'asleep', 'when there is no room')
      await page.sync(boxes, { awake: 3, checkMinutes: 30 })
      await soon('c')
      await page.until('c', 'ready')
    })
  } finally {
    await page.close()
    server.stop()
  }
}

const testSend = jobPart(
  'send',
  9355,
  {
    ...{ en: {}, nocc: { cc: 'never' }, from: { from: 'me' } },
    closes: { sent: 'closes', noNew: true },
  },
  [team('en'), { ...team('from'), id: 'wrong' }],
  async ({ page, server, step, last }) => {
    await step('send, with Cc and Bcc, exactly once', async () => {
      const more = mail(1, { cc: [{ email: 'c@example.com' }], bcc: [{ email: 'b@example.com' }] })
      const job = JSON.stringify({ id: 'same', mailbox_id: 'en', action: 'send', ...more })
      const answers = await page.evaluate(
        `Promise.all([window.atrium.mailWebRun(${job}), window.atrium.mailWebRun(${job})])`,
      )
      const done = { done: true, signature: 'page' }
      same(answers, [done, done], 'answers')
      same(server.sends.length, 1, 'sent')
      const { to, cc, bcc, subject, body } = last()
      same(
        { to, cc, bcc },
        { to: ['jan@example.com'], cc: ['c@example.com'], bcc: ['b@example.com'] },
        'people',
      )
      same(subject, 'Plan & <b> 1', 'subject')
      asWritten(body)
    })
    await step('nothing goes out with a recipient missing or from the wrong address', async () => {
      const before = server.sends.length
      const cc = mail(6, { cc: [{ email: 'c@example.com' }] })
      await page.refused(page.run('nocc', 'send', cc), /did not take Cc as asked. Nothing was sent/)
      await page.refused(
        page.run('wrong', 'send', mail(6)),
        /does not show that this mail goes out from/,
      )
      same(server.sends.length, before, 'sent')
      await page.run('team', 'send', mail(7))
      same(server.sends.length, before + 1, 'sent from team')
    })
    await step('a page that closes itself before the mail is out still sends it', async () => {
      const before = server.sends.length
      const answer = await page.run('closes', 'send', mail(9))
      same(answer?.done, true, 'done')
      same(server.sends.length, before + 1, 'sent')
      same(server.user('closes').sent[0].subject, 'Plan & <b> 9', 'in the sent mail')
    })
    await step('mails right after each other all go out, each once', async () => {
      const before = server.sends.length
      const all = [31, 32, 33].map((n) => page.run('en', 'send', mail(n)))
      const answers = await Promise.all(all)
      same(
        answers.map((a) => a.done),
        [true, true, true],
        'answers',
      )
      const subjects = server.sends.slice(before).map((m) => m.subject)
      same(subjects, ['Plan & <b> 31', 'Plan & <b> 32', 'Plan & <b> 33'], 'sent')
    })
    await step('a long text is typed into the page', async () => {
      const text = Array.from({ length: 200 }, (_, i) => `Line ${i} of a long mail`).join('\n')
      await page.run('en', 'send', mail(8, { text }))
      assert(last().body.replace(/\n+/g, '\n').startsWith(text), 'the text is not the same')
    })
  },
)

const testSigns = jobPart(
  'signs',
  9372,
  { en: {}, marked: { marked: true }, deep: { unsigned: true } },
  [],
  async ({ page, server, step }) => {
    const sign = (words) => ({
      own_sign: true,
      keep_sign: true,
      signature: words,
      formatted: [['p', { style: 'color:red' }, words]],
      pictures: [],
    })
    // The signature that somebody saw in Atrium, what the page then says, and the end of the mail.
    const cases = [
      ['the same as on the page', sign('Kind regards, Me'), 'page', 'Kind regards, Me'],
      ['another one', sign('Best wishes, Alex'), 'atrium', 'Best wishes, Alex'],
      [
        'one that was changed for this mail',
        { ...sign('Kind regards, Me'), keep_sign: false },
        'atrium',
        'Kind regards, Me',
      ],
      ['none', { own_sign: true }, 'none', ''],
    ]
    for (const [what, signed, from, end] of cases) {
      await step(`the mail goes out with the signature in the editor: ${what}`, async () => {
        for (const [who, answer] of [
          ['en', false],
          ['marked', false],
          ['marked', true],
          ['deep', true],
        ]) {
          const { inbox, drafts } = server.user(who)
          const written = { body: [['div', {}, 'Dear Jan']], ...signed }
          const text = { text: 'Dear Jan' }
          const job = answer
            ? { key: inbox[3].key, ...mail(0, { to: [], subject: '', ...text }) }
            : mail(40, text)
          const { signature } = await page.run(who, 'draft', { ...job, ...written })
          const wanted = who === 'deep' && from === 'page' ? 'atrium' : from
          same(signature, wanted, `${who}, ${answer ? 'answer' : 'new'}: signature`)
          const words = ['Dear Jan', end, answer && 'Old'].filter(Boolean).join(' ')
          const now = () => drafts[0].body.replace(/\s+/g, ' ').trim()
          await page.poll(async () => now() === words, 'the draft').catch(() => undefined)
          same(now(), words, `${who}, ${answer ? 'answer' : 'new'}: text`)
        }
      })
    }
  },
)

const testFiles = jobPart(
  'files',
  9371,
  { en: {}, drops: { paste: 'no' }, nofiles: { noFiles: true }, data: { data: true } },
  [],
  async ({ page, server, step, last }) => {
    await step('files go along, and nothing goes out without them', async () => {
      const file = (name, type, size) => ({
        ...{ name, type },
        data: Buffer.alloc(size, 'atrium').toString('base64'),
      })
      const large = file('Plan 2027.pdf', 'application/pdf', 2_500_000)
      const files = [large, file('photo.png', 'image/png', 900)]
      await page.run('en', 'send', mail(20, { files }))
      const want = files.map((f) => [f.name, Buffer.from(f.data, 'base64').length])
      same([last().files, last().subject], [want, 'Plan & <b> 20'], 'files')
      await page.run('drops', 'send', mail(21, { files: [large] }))
      same(last().files, want.slice(0, 1), 'dropped')
      const before = server.sends.length
      await page.refused(
        page.run('nofiles', 'send', mail(22, { files: [large] })),
        /did not take the file “Plan 2027.pdf”. Nothing was sent/,
      )
      same(server.sends.length, before, 'sent')
    })
    await step('the formatting of a mail stays', async () => {
      const body = [
        ['div', {}, ['p', {}, 'Dear ', ['b', {}, 'Ann'], ','], ['ul', {}, ['li', {}, 'one']]],
      ]
      const text = 'Dear Ann,\n- one'
      await page.run('en', 'send', { ...mail(23, { text }), body })
      same(last().bold, ['Ann', 'one'], 'formatting')
      assert(/Dear Ann,\s+one\s+Kind regards, Me/.test(last().body), `text: ${last().body}`)
    })
    await step('a mail goes on with its files, to who was asked for', async () => {
      const [{ key, subject }] = server.user('data').inbox
      const job = {
        ...{ key, forward: true, with: ['report.pdf'], near: { subject } },
        ...mail(24, { subject: '', text: 'See this' }),
      }
      await page.run('data', 'send', job)
      const { to, files, answers, body } = last()
      same([to, files, answers], [['jan@example.com'], [['report.pdf', 1]], key], 'forwarded')
      assert(body.includes('See this'), 'the text is there')
      const before = server.sends.length
      const more = { ...job, with: ['report.pdf', 'other.pdf'] }
      await page.refused(page.run('data', 'send', more), /does not show all files/)
      same(server.sends.length, before, 'sent')
    })
  },
)

const testSilent = jobPart(
  'silent',
  9356,
  {
    nl: { lang: 'nl', cc: 'typed', oneLine: true },
    de: { lang: 'de', names: true, sent: 'silent' },
  },
  [],
  async ({ page, server, step, last }) => {
    await step('draft', async () => {
      const before = server.sends.length
      await page.run('nl', 'draft', mail(9))
      assert(
        server.user('nl').drafts.some((d) => d.subject === 'Plan & <b> 9'),
        'no draft',
      )
      same(server.sends.length, before, 'sent')
    })
    await step('send where Cc must be typed and lines get lost (Dutch)', async () => {
      await page.run(
        'nl',
        'send',
        mail(2, { cc: [{ email: 'c@example.com' }, { email: 'd@example.com' }] }),
      )
      same(last().cc, ['c@example.com', 'd@example.com'], 'cc')
      asWritten(last().body)
    })
    await step('a page that says nothing: the mail is looked up in Sent (German)', async () => {
      await page.run('de', 'send', mail(3))
      same(server.user('de').sent.length, 2, 'sent')
    })
  },
)

/**
 * What makes a page slow or odd: it never says that a mail went out, it asks something, or it takes
 * seconds to load. A mail is still sent once, and there is a clear answer.
 */
const testSure = jobPart(
  'sure',
  9373,
  {
    ...{ quiet: { sent: 'silent' }, slow: { wait: 3000, sent: 'silent' } },
    reminds: { asks: 'You may have forgotten to attach a file.' },
    policy: { asks: 'This mail has a credit card number. Your organisation does not allow that.' },
    plain: { noNew: true },
    resets: { resets: true },
  },
  [],
  async ({ page, server, step, last }) => {
    const timed = async (who, job) => {
      const from = Date.now()
      const answer = await page.run(who, 'send', job)
      same(answer?.done, true, JSON.stringify(answer))
      return (Date.now() - from) / 1000
    }
    await step('a page that says nothing: the mail shows with the sent mail', async () => {
      const before = server.sends.length
      const seconds = await timed('quiet', mail(1))
      same(server.sends.length, before + 1, 'sent')
      assert(seconds < 10, `it took ${seconds} s`)
      return `${seconds} s`
    })
    await step('an answer is looked up there too', async () => {
      const { key, subject, email } = server.user('quiet').inbox[4]
      const more = mail(0, { to: [{ email }], subject: '', text: 'That is fine with me.' })
      const before = server.sends.length
      const seconds = await timed('quiet', { key, near: { subject }, ...more })
      same([server.sends.length, last().answers], [before + 1, key], 'sent')
      assert(seconds < 10, `it took ${seconds} s`)
      return `${seconds} s`
    })
    await step('a slow page is ready when somebody was writing', async () => {
      await page.run('slow', 'warm')
      const seconds = await timed('slow', mail(2))
      assert(seconds < 7, `it took ${seconds} s`)
      return `${seconds} s`
    })
    await step('a reminder of the page does not stop a mail', async () => {
      const before = server.sends.length
      await timed('reminds', mail(3))
      same(server.sends.length, before + 1, 'sent')
    })
    await step('a question of the page does, and the answer says what it is', async () => {
      const before = server.sends.length
      await page.refused(
        page.run('policy', 'send', mail(4)),
        /asks something first: “This mail has a credit card number[^”]*allow that\.”\. Nothing was sent/,
      )
      same(server.sends.length, before, 'sent')
    })
    await step('the signature in the editor goes along, once', async () => {
      const words = 'Best wishes, Alex'
      const formatted = [['p', { style: 'color:red' }, words]]
      const sign = { own_sign: true, keep_sign: true, signature: words, formatted, pictures: [] }
      const body = [['div', {}, 'Dear Jan']]
      await timed('quiet', { ...mail(7, { text: 'Dear Jan' }), body, ...sign })
      same(last().body.replace(/\s+/g, ' ').trim(), `Dear Jan ${words}`, 'text')
    })
    await step('a page that empties the mail meanwhile does not send half of it', async () => {
      const before = server.sends.length
      const files = [{ name: 'a.pdf', type: 'application/pdf', data: 'YXRyaXVt' }]
      await timed('resets', mail(6, { files }))
      same(server.sends.length, before + 1, 'sent')
      const { subject, to, body, files: gone } = last()
      same([subject, to, gone], ['Plan & <b> 6', ['jan@example.com'], [['a.pdf', 6]]], 'mail')
      asWritten(body)
    })
    await step('a page without a button for a new mail opens one by its address', async () => {
      const before = server.sends.length
      await timed('plain', mail(5))
      same(server.sends.length, before + 1, 'sent')
    })
  },
)

/** A page that does not send, and one that does but never shows it: neither may count as sent. */
const testUnseen = (name, port, sent, tries) =>
  jobPart(name, port, { [name]: { sent } }, [], async ({ page, server, step }) => {
    await step('no "sent" when it was not seen, and no second try', async () => {
      const answer = await page.run(name, 'send', mail(4))
      same(answer?.maybeSent, true, 'maybeSent')
      if (!/did not show that the mail was sent. Look in your sent mail/.test(answer.error))
        throw new Error(`the answer was ${answer.error}`)
      await sleep(1000)
      same(server.sends.length, tries, 'tries')
    })
  })

/** Memory of the app: what its processes do not share, plus their part of what they do. */
function memory(pid) {
  const rows = execFileSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number))
  const own = new Set([pid])
  for (let size = 0; size !== own.size;) {
    size = own.size
    for (const [id, parent] of rows) if (own.has(parent)) own.add(id)
  }
  let total = 0
  let renderers = 0
  for (const id of own) {
    try {
      const pss = Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${id}/smaps_rollup`, 'utf8'))[1])
      total += pss
      if (readFileSync(`/proc/${id}/cmdline`, 'utf8').includes('--type=renderer')) renderers += 1
    } catch {
      // It ended in the meantime.
    }
  }
  return { mb: Math.round(total / 1024), renderers }
}

// Ten mailboxes, of which two keep their page.
async function testMemory(display) {
  const ids = Array.from({ length: 10 }, (_, i) => `m${i}`)
  const app = await start('memory', 9353, display, {
    ...Object.fromEntries(ids.map((id) => [id, { megabytes: 80, count: 40 }])),
  })
  const { server, step } = app
  const page = await app.open()
  const boxes = ids.map((id) => box(id))
  let most = 0
  let watching = true
  const watch = (async () => {
    while (watching) {
      most = Math.max(most, (await targets(9353).catch(() => [])).length)
      await sleep(50)
    }
  })()
  const measure = async () => {
    await sleep(1500)
    return process.platform === 'linux' ? memory(page.pid) : { mb: 0, renderers: 0 }
  }
  const text = ({ mb, renderers }) => `${mb} MB in all, ${renderers} page processes`
  try {
    const empty = await measure()
    await step('ten mailboxes, two awake: never more than two pages', async () => {
      await page.sync(boxes, { awake: 2, checkMinutes: 0 })
      for (const id of ids) {
        await page.show(id)
        await page.signIn(id)
        await page.until(id, 'ready', 3)
      }
      same(most, 2, 'most pages at once')
      const now = await measure()
      return `80 MB per page; without mailboxes ${text(empty)}; with ten ${text(now)}`
    })
    await step('going round again does not grow', async () => {
      const before = await measure()
      for (const id of ids) {
        await page.show(id)
        await page.until(id, 'ready', 3)
      }
      const after = await measure()
      assert(after.mb < before.mb + 80, `${text(before)}, then ${text(after)}`)
      same(most, 2, 'most pages at once')
      return `${before.mb} MB, then ${after.mb} MB`
    })
    await step('sleeping mailboxes are checked one at a time in one extra page', async () => {
      for (const id of ids) server.user(id).inbox[9].unread = true
      await page.sync(boxes, { awake: 2, checkMinutes: 30 })
      await page.poll(
        async () => {
          const left = await page.evaluate(
            'Object.values(window.states).filter((s) => s.unread !== 4).map((s) => s.id)',
          )
          return left.length === 0 || left
        },
        'all to have 4 unread',
        60_000,
      )
      await page.poll(async () => (await targets(9353)).length === 2, 'the extra page to go')
      const read = await page.evaluate(
        `window.recent.filter((r) => r.messages.length === 30).map((r) => r.id)`,
      )
      same([...new Set(read)].sort(), ids.slice(0, 8).sort(), 'inboxes that were read')
      same(most, 3, 'most pages at once')
      return text(await measure())
    })
    await step('for comparison: all ten awake', async () => {
      await page.sync(boxes, { awake: 10, checkMinutes: 0 })
      for (const id of ids) {
        await page.show(id)
        await page.until(id, 'ready', 4)
      }
      same((await targets(9353)).length, 10, 'pages')
      const all = text(await measure())
      await page.sync(boxes, { awake: 1, checkMinutes: 0 })
      await page.poll(async () => (await targets(9353)).length === 1, 'nine pages to go')
      return `${all}; back to one: ${text(await measure())}`
    })
  } finally {
    watching = false
    await watch
    await page.close()
    server.stop()
  }
}

/** Each part has a screen of its own: a window behind another one is not drawn. */
const stops = new Set()
let screens = 0
/** Leaves nothing running when the test is cut short. */
const abort = async (why) => {
  console.error(`FAIL  ${why}`)
  for (const pid of running) {
    try {
      process.kill(pid)
    } catch {
      // It ended by itself.
    }
  }
  for (const stop of stops) await stop()
  process.exit(1)
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void abort('stopped'))
const watchdog = setTimeout(() => void abort('the test took longer than six minutes'), 360_000)
const only = process.env.ATRIUM_ONLY?.split(',')
const parts = Object.entries({
  ...(only?.includes('speed') && { speed: testSpeed }),
  pictures: testPictures,
  ...{ memory: testMemory, silent: testSilent, send: testSend, sure: testSure },
  ...{ files: testFiles, signs: testSigns },
  ...{
    pages: testPages,
    ahead: testAhead,
    lists: testLists,
    archive: testArchive,
    data: testData,
    gmail: testGmail,
    inbox: testInbox,
    other: testOther,
  },
  ...{ refuse: testUnseen('refuse', 9357, 'refuse', 0), lost: testUnseen('lost', 9358, 'lost', 1) },
}).filter(([name]) => !only || only.includes(name))
/** At the same time: most of the work is waiting for a page. */
const LANES = 5
try {
  // Each part has an app, a profile and a server of its own.
  const lane = async () => {
    for (let next = parts.shift(); next; next = parts.shift()) {
      const [name, run] = next
      const own = await openDisplay((screens += 1))
      stops.add(own.stop)
      await run(own).catch((error) => {
        results.push(false)
        console.log(`FAIL  ${name}: ${error.stack}`)
      })
      await own.stop()
      stops.delete(own.stop)
    }
  }
  await Promise.all(Array.from({ length: LANES }, lane))
} finally {
  clearTimeout(watchdog)
  rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
const failed = results.filter((ok) => !ok).length
const seconds = ((Date.now() - started) / 1000).toFixed(0)
console.log(
  failed
    ? `${failed} of ${results.length} checks failed`
    : `all ${results.length} checks passed in ${seconds} s`,
)
process.exit(failed ? 1 : 0)
