// Fast end-to-end check over the demo core: the window opens, a chat opens, a message is sent,
// the demo reply arrives, search finds a message and the page logs no errors.
// Needs a build (npm run build) and the core (make core). Exit code 1 on any failure.
//   node scripts/smoke.mjs            ATRIUM_OUT=out-x for a build in another folder,
//   ATRIUM_EXE=release/win-unpacked/Atrium.exe to test a packaged app instead of the build,
//   ATRIUM_VERSION=1.2.3 to check that the app says it is that version
import { execFileSync, spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { launch } from './drive.mjs'

const started = Date.now()
const results = []
let current = 'the start of the app'
const step = async (name, fn) => {
  current = name
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`ok    ${name}`)
  } catch (error) {
    results.push({ name, ok: false })
    console.log(`FAIL  ${name}: ${error instanceof Error ? error.message : error}`)
  }
}
const assert = (condition, message) => {
  if (!condition) throw new Error(message)
}

/** Starts the MCP server like an AI agent does. */
function startAgent({ command, args }) {
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'] })
  const waiting = new Map()
  let id = 0
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line)
    waiting.get(message.id)?.(message)
    waiting.delete(message.id)
  })
  const call = async (method, params) => {
    id += 1
    const answer = new Promise((done, fail) => {
      waiting.set(id, done)
      setTimeout(() => fail(new Error(`no answer to ${method}`)), 30_000).unref()
    })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    const { result, error } = await answer
    if (error) throw new Error(error.message)
    return result
  }
  return {
    call,
    async tool(name, args = {}) {
      const { content, isError } = await call('tools/call', { name, arguments: args })
      if (isError) throw new Error(content[0].text)
      return JSON.parse(content[0].text)
    },
    stop: () => child.stdin.end(),
  }
}

// A hung app must not hang CI.
const watchdog = setTimeout(() => {
  console.error(`FAIL  smoke test took longer than four minutes, at: ${current}`)
  process.exit(1)
}, 240_000)

const page = await launch({
  port: Number(process.env.ATRIUM_PORT ?? 9333),
  exe: process.env.ATRIUM_EXE ? resolve(process.env.ATRIUM_EXE) : undefined,
  // A portable build unpacks itself first, and macOS scans a new app before its first start.
  timeout: process.env.ATRIUM_EXE ? 150_000 : 20_000,
}).catch((error) => {
  console.error(`FAIL  the app did not start: ${error.message}`)
  process.exit(1)
})
const text = `smoke ${Date.now()}`

try {
  await page.size(1440, 900)

  await step('the inbox shows the demo chats', async () => {
    // The core may still be starting, which is slow on a busy machine.
    await page.waitFor(`document.querySelector('.inbox-list .row-name')`, 40_000)
    const rows = await page.evaluate(`document.querySelectorAll('.inbox-list .row').length`)
    assert(rows >= 3, `only ${rows} chats in the inbox`)
  })

  await step('the bridge and settings work', async () => {
    const info = await page.evaluate(`(async () => {
      const a = window.atrium
      const settings = await a.getDesktopSettings()
      const refused = await a.setDesktopSettings({ globalHotkey: 'banana' }).then(() => false, () => true)
      return { version: await a.getAppVersion(), keys: Object.keys(settings).sort().join(), refused }
    })()`)
    assert(/^\d+\.\d+/.test(info.version), `odd version ${info.version}`)
    const want = process.env.ATRIUM_VERSION
    assert(!want || info.version === want, `version ${info.version}, expected ${want}`)
    assert(
      info.keys ===
        'autoUpdate,betaUpdates,globalHotkey,hideFromCapture,openAtLogin,proxy,proxyLocked,tray',
      `odd settings ${info.keys}`,
    )
    assert(info.refused, 'a wrong shortcut was accepted')
  })

  await step('open a chat', async () => {
    await page.click('.inbox-list .row', 'Sanne')
    await page.waitFor(`document.querySelector('textarea[aria-label="Message"]')`)
  })

  await step('send a message', async () => {
    await page.click('textarea[aria-label="Message"]')
    await page.type(text)
    await page.key('Enter')
    await page.waitFor(`document.body.innerText.includes(${JSON.stringify(text)})`)
  })

  await step('the reply arrives', async () => {
    // In the chat itself: the list of chats can show it a moment earlier.
    await page.waitFor(
      `[...document.querySelectorAll('.thread [data-message]')].some(m => m.innerText.includes('automatic demo reply'))`,
      15_000,
    )
  })

  await step('message actions appear on focus and hover', async () => {
    const messages = `[...document.querySelectorAll('.thread [data-message]')]`
    const more = `.msg-actions button[aria-label="More"]`
    const sent = `${messages}.find(m => m.innerText.includes(${JSON.stringify(text)}))`
    await page.evaluate(`${sent}.focus({ preventScroll: true })`)
    await page.waitFor(
      `document.querySelector('[data-message]:focus ${more}')?.checkVisibility({ visibilityProperty: true })`,
    )
    const reply = `${messages}.findLast(m => m.innerText.includes('automatic demo reply'))`
    // A new message still moves while the chat scrolls to it, so point at where it is now.
    const shown = `(() => {
      const row = ${reply}
      return row?.matches(':hover') &&
        row.querySelector('${more}')?.checkVisibility({ visibilityProperty: true })
    })()`
    const end = Date.now() + 10_000
    while (!(await page.evaluate(`!!${shown}`))) {
      assert(Date.now() < end, 'The actions of the reply did not appear on hover')
      const point = await page.evaluate(`(() => {
        const box = ${reply}?.getBoundingClientRect()
        return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      })()`)
      if (point) await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
      await page.sleep(50)
    }
  })

  await step('Esc closes the chat and keeps the draft', async () => {
    const field = `document.querySelector('textarea[aria-label="Message"]')`
    await page.click('textarea[aria-label="Message"]')
    await page.type('half a thought')
    await page.key('Escape')
    await page.waitFor(`!${field} && document.querySelector('.inbox-list .row')`)
    await page.click('.inbox-list .row', 'Sanne')
    await page.waitFor(`${field}?.value === 'half a thought'`)
  })

  await step('the edge of the list makes it wider', async () => {
    const width = () =>
      page.evaluate(`Math.round(document.querySelector('.inbox').getBoundingClientRect().width)`)
    const before = await width()
    const { x, y } = await page.evaluate(`(() => {
      const r = document.querySelector('.inbox-edge').getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })()`)
    const mouse = (type, to) =>
      page.send('Input.dispatchMouseEvent', {
        type,
        x: to,
        y,
        button: 'left',
        buttons: 1,
        clickCount: 1,
      })
    await mouse('mousePressed', x)
    await mouse('mouseMoved', x + 25)
    await mouse('mouseMoved', x + 50)
    await mouse('mouseReleased', x + 50)
    assert((await width()) === before + 50, `${before} became ${await width()}`)
    await page.evaluate(`document.querySelector('.inbox-edge')
      .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
    await page.waitFor(
      `Math.round(document.querySelector('.inbox').getBoundingClientRect().width) === ${before}`,
    )
  })

  await step('a passcode locks Atrium, and keys do not get past it', async () => {
    const settings = `document.querySelector('#s-app-lock')`
    // Ready to type in: the step of the page that has this name.
    const field = (name) =>
      `document.activeElement?.matches('.lock input[aria-label="${name}"]:not([readonly])')`
    await page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',
      { key: 'l', code: 'KeyL', ctrlKey: !/Mac/.test(navigator.platform), metaKey: /Mac/.test(navigator.platform), altKey: true, bubbles: true }))`)
    await page.waitFor(settings)
    await page.click('#s-app-lock button', 'Set a passcode')
    // The last digit goes on by itself.
    await page.waitFor(field('Set a passcode'))
    await page.type('471147')
    await page.waitFor(field('Type it once more'))
    await page.type('471147')
    await page.waitFor(`document.querySelector('.passcode-code')`)
    await page.click('.lock button', 'I kept it')
    await page.waitFor(
      `!document.querySelector('.lock') && document.querySelector('#s-lock-after')`,
    )
    await page.evaluate(
      `[...document.querySelectorAll('button')].find((b) => b.innerText === 'Lock').click()`,
    )
    await page.waitFor(`document.querySelector('.lock input') === document.activeElement`)
    const seen = await page.evaluate(`document.body.innerText`)
    assert(!seen.includes('Sanne'), 'a name shows on the lock')
    await page.key('Escape')
    await page.type('123456')
    await page.key('Enter')
    await page.waitFor(
      `document.querySelector('.lock')?.innerText.includes('That is not the passcode')`,
    )
    await page.type('471147')
    await page.key('Enter')
    await page.waitFor(`!document.querySelector('.lock') && ${settings}`)
    await page.click('#s-app-lock button', 'Turn off')
    await page.waitFor(field('Passcode you have now'))
    await page.type('471147')
    await page.waitFor(
      `!document.querySelector('.lock') && !document.querySelector('#s-lock-after')`,
    )
    await page.key('Escape')
    await page.waitFor(`document.querySelector('.inbox-search')`)
  })

  await step('search finds a message', async () => {
    await page.click('.inbox-search')
    await page.waitFor(`document.querySelector('input[role="combobox"]')`)
    await page.type('swimming')
    await page.waitFor(
      `[...document.querySelectorAll('[role="listbox"] [role="option"]')].some((e) => e.innerText.toLowerCase().includes('swimming'))`,
      8000,
    )
    await page.key('Escape')
  })

  await step('a chat opened from the command bar is ready to write in', async () => {
    const field = `document.querySelector('textarea[aria-label="Message"]')`
    await page.click('textarea[aria-label="Message"]')
    await page.key('Escape')
    await page.waitFor(`!${field}`)
    await page.key('k', process.platform === 'darwin' ? 4 : 2)
    await page.waitFor(`document.querySelector('input[role="combobox"]')`)
    await page.type('Sanne')
    await page.waitFor(
      `document.querySelector('[role="option"][aria-selected="true"]')?.innerText.includes('Sanne')`,
    )
    await page.key('Enter')
    await page.waitFor(`${field} && document.activeElement === ${field}`)
  })

  await step('mail opens, shows its page in a frame and can be archived', async () => {
    await page.click('.rail button', 'Mail')
    await page.waitFor(`document.querySelector('.mail-list h1')?.innerText === 'All inboxes'`)
    await page.waitFor(`document.querySelectorAll('.mail-row').length >= 5`)
    await page.click('.mail-boxes .together .box-row', 'Sent')
    await page.waitFor(`document.querySelector('.mail-list h1')?.innerText === 'Sent'`)
    await page.click('.mail-boxes .box-row', 'Today')
    await page.waitFor(`document.querySelector('.mail-page h1')?.innerText === 'Today'`)
    await page.waitFor(`document.querySelectorAll('.mail-line').length >= 5`)
    await page.click('.mail-boxes .box-row', 'Work')
    await page.waitFor(`document.querySelectorAll('.mail-row').length >= 5`)
    await page.click('.mail-row', 'Your order is ready')
    await page.waitFor(`document.querySelector('iframe.mail-frame')?.style.height`)
    // The keys go to the frame after a click in the mail; Escape still closes it.
    // A click right after the mail appears can come before its frame listens, so click again then.
    const inFrame = `document.activeElement?.matches('iframe.mail-frame')`
    const end = Date.now() + 10_000
    while (!(await page.evaluate(inFrame))) {
      assert(Date.now() < end, 'A click in the mail did not give it the focus')
      await page.click('iframe.mail-frame')
      await page.waitFor(inFrame, 500).catch(() => undefined)
    }
    await page.key('Escape')
    await page.waitFor(
      `!document.querySelector('iframe.mail-frame') && document.querySelector('.mail-list')`,
    )
    await page.click('.mail-row', 'Notes of Monday')
    await page.waitFor(
      `document.querySelector('.mail-text')?.innerText.includes('two more photos')`,
    )
    await page.key('e')
    await page.waitFor(
      `![...document.querySelectorAll('.mail-row')].some((e) => e.innerText.includes('Notes of Monday'))`,
    )
  })

  await step('an invitation asks before it answers', async () => {
    await page.click('.mail-row', 'Planning of the launch')
    await page.waitFor(`document.querySelector('.mail-invite')?.innerText.includes('Every week')`)
    await page.click('.mail-invite button', 'Yes')
    // The first press only asks, and says to whom the answer goes.
    await page.waitFor(
      `[...document.querySelectorAll('.mail-answers button')].some((e) => e.innerText.includes('Sure?') && e.title.includes('jonas@example.com'))`,
    )
    if (
      await page.evaluate(
        `document.querySelector('.mail-invite').innerText.includes('You answered')`,
      )
    )
      throw new Error('The answer went out after one press')
    await page.click('.mail-invite button', 'Yes')
    await page.waitFor(
      `document.querySelector('.mail-invite')?.innerText.includes('You answered “Yes”')`,
    )
  })

  await step('mail can wait: snoozed and back, planned and taken back', async () => {
    const row = `[...document.querySelectorAll('.mail-row')].find((e) => e.innerText.includes('Offer for the new'))`
    await page.click('.mail-row', 'Offer for the new')
    await page.key('h')
    await page.click('.when .menu-item', 'Tomorrow')
    await page.waitFor(`!${row}`)
    await page.click('.mail-boxes .box-row', 'More')
    await page.click('.mail-boxes .box-row', 'Snoozed')
    await page.waitFor(
      `[...document.querySelectorAll('.mail-line')].find((e) => e.innerText.includes('Offer for the new'))`,
    )
    await page.evaluate(
      `[...document.querySelectorAll('.mail-line')].find((e) => e.innerText.includes('Offer for the new')).querySelector('[aria-label^="Back to the inbox"]').click()`,
    )
    await page.waitFor(
      `![...document.querySelectorAll('.mail-line')].find((e) => e.innerText.includes('Offer for the new'))`,
    )

    await page.click('.mail-boxes .box-row', 'Work')
    await page.waitFor(row)
    await page.click('.mail-row', 'Offer for the new')
    await page.key('r')
    await page.waitFor(
      `document.activeElement?.matches('.mail-rich') && document.activeElement.innerText.includes('Studio Halden')`,
    )
    await page.type('Thursday is fine')
    await page.click('.split-more')
    await page.click('.menu-item', 'Next week')
    await page.waitFor(`document.querySelector('.toast-line')?.innerText.includes('Goes out')`)
    await page.click('.mail-boxes .box-row', 'Outbox')
    await page.waitFor(
      `[...document.querySelectorAll('.mail-line')].find((e) => e.innerText.includes('Re: Offer for the new'))`,
    )
    await page.click('.toast-do', 'Undo')
    await page.waitFor(
      `document.querySelector('.mail-rich')?.innerText.startsWith('Thursday is fine')`,
    )
    await page.click('.rail button', 'All chats')
    await page.waitFor(`document.querySelector('.inbox-list .row-name')`)
  })

  /** After an answer the dialog takes a moment to go, and until then it catches the next click. */
  const dialogGone = () => page.waitFor(`!document.querySelector('[role="dialog"]')`)

  let agent
  await step('an AI agent connects and lists the accounts', async () => {
    await page.click('button', 'Settings')
    await page.click('.settings-tab', 'AI and speech')
    await page.waitFor(`document.querySelector('#s-agents input:not(:disabled)')`)
    await page.click('#s-agents')
    // Turning it on copies the whole core, which takes a while on a busy computer.
    await page.waitFor(`document.querySelector('.agent-setup')`, 60_000)
    await page.click('.segmented button', 'Other')
    await page.waitFor(`document.querySelector('.agent-setup').textContent.includes('mcpServers')`)
    const setup = await page.evaluate(`document.querySelector('.agent-setup').textContent`)
    const server = JSON.parse(setup).mcpServers.atrium
    agent = startAgent(server)
    agent.setup = server
    const hello = await agent.call('initialize', { protocolVersion: '2025-06-18' })
    assert(hello.serverInfo.name === 'atrium', 'odd MCP server')
    const accounts = await agent.tool('list_accounts')
    assert(accounts.length >= 3, `only ${accounts.length} accounts`)
    agent.account = accounts.at(-1)
  })

  // The demo core cannot sign in, so the page gets the answers of a sign-in with a code.
  await page.evaluate(`(() => {
    const real = window.fetch
    let n = 0
    let finish = () => {}
    window.finishSignIn = () => finish()
    const json = (body) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
    window.fetch = async (url, options) => {
      const path = new URL(url).pathname
      if (!path.startsWith('/v1/logins')) return real(url, options)
      if (options.method === 'DELETE') return new Response(null, { status: 204 })
      if (path === '/v1/logins') {
        n += 1
        return json({ login_id: 'l' + n, step_id: 's', type: 'display_and_wait', instructions: 'Sign-in ' + n, display: { type: 'code', data: 'ABCD' } })
      }
      await new Promise((done, fail) => {
        finish = done
        options.signal?.addEventListener('abort', () => fail(new DOMException('', 'AbortError')))
      })
      return json({ login_id: 'l' + n, step_id: 'end', type: 'complete', instructions: '', complete: { account_id: 'new' } })
    }
  })()`)

  await step('the agent asks to add an account and the sign-in page opens', async () => {
    const asked = await agent.tool('add_account', { network: 'whatsapp' })
    await page.waitFor(
      `document.querySelector('[role="dialog"]')?.innerText.includes('Add a WhatsApp account?')`,
    )
    await page.click('[role="dialog"] button', 'Continue')
    await dialogGone()
    await page.waitFor(`document.querySelector('.connect h1')?.innerText === 'Connect WhatsApp'`)
    await page.waitFor(`document.querySelector('.connect').innerText.includes('Sign-in 1')`)
    // Leaving the page without signing in is a "no".
    await page.click('.rail button', 'Settings')
    const { status } = await agent.tool('check_request', { request_id: asked.id })
    assert(status === 'declined', `the request is ${status}`)
  })

  await step('the agent asks to move accounts and the sign-ins follow each other', async () => {
    const asked = await agent.tool('move_accounts', {
      accounts: [
        { network: 'whatsapp', label: 'Private' },
        { network: 'telegram' },
        { network: 'whatsapp', label: 'Work' },
      ],
    })
    await page.waitFor(
      `document.querySelector('[role="dialog"]')?.innerText.includes('connect 3 accounts')`,
    )
    await page.click('[role="dialog"] button', 'Continue')
    await dialogGone()
    await page.waitFor(`document.querySelectorAll('.move-list li').length === 2`)
    // The demo has no Telegram.
    await page.waitFor(
      `document.querySelector('.connect').innerText.includes('Not in Atrium yet: Telegram')`,
    )
    await page.click('.connect button', 'Start with 2 accounts')
    await page.waitFor(`document.querySelector('.connect').innerText.includes('1 of 2')`)
    await page.waitFor(`document.querySelector('.connect').innerText.includes('Sign-in 2')`)
    await page.evaluate('window.finishSignIn()')
    await page.waitFor(`document.querySelector('.connect').innerText.includes('2 of 2')`)
    await page.waitFor(`document.querySelector('.connect').innerText.includes('Sign-in 3')`)
    await page.click('.connect button', 'Skip this account')
    await page.waitFor(`document.querySelector('.connect h1')?.innerText === '1 account connected'`)
    const { status } = await agent.tool('check_request', { request_id: asked.id })
    assert(status === 'done', `the request is ${status}`)
    await page.click('.connect button', 'Open inbox')
  })

  await step('the agent can only remove an account after a confirmation', async () => {
    const id = agent.account.id
    const has = async () => (await agent.tool('list_accounts')).some((a) => a.id === id)
    const asked = await agent.tool('remove_account', { account_id: id })
    await page.waitFor(
      `document.querySelector('[role="dialog"]')?.innerText.includes('Remove this')`,
    )
    assert(await has(), 'the account went without a confirmation')
    await page.click('[role="dialog"] button', 'Remove account')
    await dialogGone()
    const { status } = await agent.tool('check_request', { request_id: asked.id })
    assert(status === 'done', `the request is ${status}`)
    assert(!(await has()), 'the account is still there')
  })

  const dialogSays = (words) =>
    page.waitFor(
      `document.querySelector('[role="dialog"]')?.innerText.includes(${JSON.stringify(words)})`,
    )

  await step('an agent cannot read chats until the user allows it', async () => {
    const refused = await agent.tool('list_chats').then(
      () => false,
      (error) => error.message.includes('What agents may do'),
    )
    assert(refused, 'the chats were open')
    await page.click('.rail button', 'Settings')
    await page.waitFor(`document.querySelector('#s-agent-level')`)
    await page.click('#s-agent-level button', 'Ask me first')
    await page.waitFor(
      `document.querySelector('#s-agent-level [aria-pressed="true"]').innerText === 'Ask me first'`,
    )
    const { chats } = await agent.tool('list_chats', { limit: 100 })
    agent.chat = chats.find((c) => c.title.includes('Sanne'))
    assert(agent.chat, 'the chat with Sanne is not in the list')
  })

  await step('mail has a level of its own, and a mail of the agent waits for a yes', async () => {
    const refused = await agent.tool('list_mail').then(
      () => false,
      (error) => error.message.includes('does not allow'),
    )
    assert(refused, 'the mail was open to an agent that may use the chats')
    await page.click('summary', 'Agents in your mail and calendar')
    await page.click('#s-agents-mail button', 'Ask me')
    await page.waitFor(
      `document.querySelector('#s-agents-mail [aria-pressed="true"]').innerText === 'Ask me'`,
    )
    const { mailboxes } = await agent.tool('list_mailboxes')
    const words = `mail ${text}`
    const asked = await agent.tool('send_mail', {
      mailbox_id: mailboxes[0].id,
      to: ['noor@example.com'],
      subject: 'Smoke',
      text: words,
    })
    assert(asked.status === 'waiting', `the mail is ${asked.status}`)
    await dialogSays(words)
    await page.waitFor(`document.querySelector('[role="dialog"] [type="submit"]:not(:disabled)')`)
    await page.click('[role="dialog"] [type="submit"]')
    await dialogGone()
    const { status } = await agent.tool('check_request', { request_id: asked.id })
    assert(status === 'done', `the request is ${status}`)
    const { messages } = await agent.tool('list_mail', { folder: 'sent' })
    assert(messages[0]?.subject === 'Smoke', 'the mail is not with the sent mail')
  })

  await step('a mail rule and unsubscribing are shown first, with the focus on No', async () => {
    const { messages } = await agent.tool('list_mail', { limit: 50 })
    const letter = messages.find((m) => m.from.email === 'offers@lumen.example')
    const rule = { when: { from: ['noor'] }, then: { move: 'trash' } }
    for (const [tool, args, words] of [
      ['save_mail_rule', { rule }, ['“noor”', 'Move to the trash', 'mails in the inbox now']],
      ['unsubscribe_mail', { id: letter?.id }, ['Unsubscribe from Lumen Shop?', 'lumen.example']],
    ]) {
      const asked = await agent.tool(tool, args)
      for (const w of words) await dialogSays(w)
      await page.waitFor(
        `document.activeElement?.closest('[role="dialog"]') && document.activeElement.innerText === 'No'`,
      )
      await page.click('[role="dialog"] button', 'No')
      await dialogGone()
      const { status } = await agent.tool('check_request', { request_id: asked.id })
      assert(status === 'declined', `${tool} is ${status}`)
    }
  })

  await step('a message of the agent goes out after a yes, exactly as shown', async () => {
    const words = `agent ${text}`
    const sending = agent.tool('send_message', { chat_id: agent.chat.id, text: words })
    await dialogSays(words)
    await page.waitFor(`document.querySelector('[role="dialog"] [type="submit"]:not(:disabled)')`)
    await page.click('[role="dialog"] button', 'Send')
    await dialogGone()
    agent.message = await sending
    assert(agent.message.text === words, `sent ${JSON.stringify(agent.message)}`)
  })

  await step('the agent stops when the user says no', async () => {
    const deleting = agent.tool('delete_message', { message_id: agent.message.id }).then(
      () => 'deleted',
      (error) => error.message,
    )
    await dialogSays('Delete this message')
    await page.waitFor(`document.querySelector('[role="dialog"] [type="submit"]:not(:disabled)')`)
    await page.click('[role="dialog"] button', 'Not now')
    await dialogGone()
    assert((await deleting).includes('said no'), `the answer was ${await deleting}`)
    const { deleted } = await agent.tool('get_message', { message_id: agent.message.id })
    assert(!deleted, 'it was deleted after a no')
  })

  await step('the agent changes settings and writes a draft', async () => {
    const now = await agent.tool('change_settings', { settings: { theme: 'dark', compact: true } })
    assert(now.theme === 'dark' && now.compact === true, JSON.stringify(now))
    await page.waitFor(`document.documentElement.dataset.theme === 'dark'`)
    // The user left a draft in this chat above. The agent may only replace it on purpose.
    const draft = { chat_id: agent.chat.id, text: 'from the agent' }
    const refused = await agent.tool('save_draft', draft).catch((err) => String(err))
    assert(String(refused).includes('half a thought'), JSON.stringify(refused))
    await agent.tool('save_draft', { ...draft, replace: true })
    await agent.tool('open_chat', { chat_id: agent.chat.id })
    await page.waitFor(
      `document.querySelector('textarea[aria-label="Message"]')?.value === 'from the agent'`,
    )
    await agent.tool('save_draft', { chat_id: agent.chat.id, text: '', replace: true })
  })

  await step('the agent adds a chat background and switches back to it', async () => {
    const path = resolve(import.meta.dirname, '../resources/icon.png')
    const { chatBackground } = await agent.tool('add_chat_background', { path })
    await page.waitFor(`document.documentElement.dataset.chatBg === 'photo'`)
    await agent.tool('change_settings', { settings: { chatBackground: 'dots' } })
    await page.waitFor(`document.documentElement.dataset.chatBg === 'dots'`)
    await agent.tool('change_settings', { settings: { chatBackground } })
    await page.waitFor(`document.documentElement.dataset.chatBg === 'photo'`)
    const wrong = await agent
      .tool('add_chat_background', { path: import.meta.filename })
      .catch((err) => err.message)
    assert(String(wrong).includes('could not be read'), JSON.stringify(wrong))
    await agent.tool('change_settings', { settings: { chatBackground: 'none' } })
  })

  await step('the same tools work as commands', async () => {
    const { command } = agent.setup
    const run = (...args) => execFileSync(command, args, { encoding: 'utf8', timeout: 30_000 })
    const out = run('cli', 'list-chats', '--limit', '3', '--compact')
    assert(JSON.parse(out).chats.length === 3, out.slice(0, 200))
    const found = run('mail', 'search', '--folder', 'inbox', 'Invitation: Planning')
    const id = /^[* ] (\S+)/m.exec(found)?.[1] ?? ''
    const invite = run('mail', 'invite', id)
    assert(/When +20\d\d-/.test(invite) && /Jonas/.test(invite), `${found}\n${invite}`)
  })
  agent?.stop()

  await step('no errors in the console', async () => {
    assert(page.problems.length === 0, page.problems.slice(0, 3).join(' | '))
  })
} finally {
  await page.close()
  clearTimeout(watchdog)
}

const failed = results.filter((r) => !r.ok).length
console.log(
  failed
    ? `${failed} of ${results.length} checks failed`
    : `all ${results.length} checks passed in ${((Date.now() - started) / 1000).toFixed(1)} s`,
)
process.exit(failed ? 1 : 0)
