// Imitates the web mail of Outlook and Gmail for mail-web.mjs: the structure of the pages as they
// are known (roles, data attributes, order), with made-up mail. One https server plays all hosts.
import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { URL, URLSearchParams, fileURLToPath } from 'node:url'

const page = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8')

const signIn = (host, next) => `<!doctype html><title>Sign in</title>
<form method="post" action="https://${host}/fixture/sign-in">
<input type="email" name="loginfmt"><input type="password" name="passwd">
<input type="hidden" name="next" value="${next.replace(/"/g, '&quot;')}"><button>Next</button></form>`

/** Microsoft asks which account, also when the only one is still signed in. */
const choose = (host, next, name) => `<!doctype html><title>Pick an account</title>
<form method="post" action="https://${host}/fixture/sign-in">
<input type="hidden" name="loginfmt" value="${name}@example.com">
<input type="hidden" name="next" value="${next.replace(/"/g, '&quot;')}">
<div role="button" tabindex="0" data-test-id="${name}@example.com" onclick="this.closest('form').submit()">${name}@example.com Signed in</div>
<div role="button" tabindex="0" id="otherTile">Use another account</div></form>`

/** What the folders in the address of the page are called here. */
const FOLDERS = { sentitems: 'sent', junkemail: 'junk', deleteditems: 'trash' }
/** One dark pixel. */
export const LOGO =
  'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwAQMAAABtzGvEAAAABlBMVEUfnooSO12N/3PAAAAAFklEQVR42mPgBwMGkqn/YEA6NcztAwDtPJfhB12GGwAAAABJRU5ErkJggg=='

/** As Outlook writes it in the title of a row. */
const stamp = (d) => {
  const two = (n) => String(n).padStart(2, '0')
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]
  return `${day} ${two(d.getMonth() + 1)}/${two(d.getDate())}/${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`
}

function mailbox(name, count) {
  const inbox = Array.from({ length: count }, (_, i) => ({
    key: name.startsWith('g')
      ? `18f${String(i).padStart(13, '0')}`
      : `AAQkADfixture${name}${String(i).padStart(4, '0')}+/x=`,
    from: `Sender ${i}`,
    email: `sender${i}@example.com`,
    subject: `Subject ${i} of ${name}`,
    snippet: `First words of mail ${i}`,
    body: `Hello,\n\nThis is the text of mail ${i} for ${name}.`,
    unread: i < 3,
    // Every third is in the other part of the inbox, for a page that has two.
    other: i % 3 === 2,
    at: `Tue 12/22/2026 ${String(23 - Math.floor(i / 60)).padStart(2, '0')}:${String(59 - (i % 60)).padStart(2, '0')}`,
  }))
  const old = (key) => [{ ...inbox[0], key: `${key}0000000000000000`, unread: false }]
  return {
    inbox,
    sent: old('AAQkADoldsent'),
    drafts: old('AAQkADolddraft'),
    archive: [],
    trash: [],
    junk: [],
    // Folders inside others, for a page with the whole tree.
    nested: {
      Customers: [],
      'Halden Group': old('AAQkADgroup'),
      Halden: inbox.slice(0, 3).map((m, i) => ({
        ...{ ...m, key: `AAQkADhalden${String(i).padStart(12, '0')}`, unread: false },
        ...{ subject: `Order ${i}`, body: `Text of order ${i}` },
      })),
      Years: Array.from({ length: 130 }, (_, i) => ({
        ...{ ...inbox[0], key: `AAQkADyears${String(i).padStart(12, '0')}`, unread: false },
        ...{ subject: `Letter ${i}`, body: `Text of letter ${i}` },
      })),
    },
  }
}

/** options: { lang, count, ... } per user; see outlook.html for what a page can do wrong. */
export async function startMailServer(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'atrium-cert-'))
  const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')]
  execFileSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=fixture'],
      ...['-keyout', key, '-out', cert],
    ],
    { stdio: 'ignore' },
  )
  const tls = { key: readFileSync(key), cert: readFileSync(cert) }
  rmSync(dir, { recursive: true, force: true })

  const users = new Map()
  const user = (name) => {
    if (!users.has(name)) users.set(name, mailbox(name, options[name]?.count ?? 40))
    return users.get(name)
  }
  const hosts = new Set()
  const sends = []

  const act = (box, { op, key: id, mail, to }) => {
    const found = box.inbox.find((m) => m.key === id)
    if (op === 'move') {
      const places = [...Object.values(box).filter(Array.isArray), ...Object.values(box.nested)]
      const from = places.find((list) => list.some((m) => m.key === id))
      const [moved] = from.splice(
        from.findIndex((m) => m.key === id),
        1,
      )
      ;(box[to] ?? box[FOLDERS[to]] ?? box.nested[to]).unshift(moved)
    }
    if ((op === 'star' || op === 'unstar') && found) found.starred = op === 'star'
    if (op === 'seen' && found) found.unread = false
    if (op === 'unread' && found) found.unread = true
    if ((op === 'archive' || op === 'trash') && found) {
      box.inbox.splice(box.inbox.indexOf(found), 1)
      box[op].unshift(found)
    }
    if (op === 'send' || op === 'draft') {
      const made = {
        // An answer stays in the conversation of the mail that it answers.
        ...{
          key: (op === 'send' && mail.answers) || `AAQkADnewmail${Date.now()}00000`,
          from: 'Me',
          email: 'me@example.com',
        },
        ...{
          subject: mail.subject,
          snippet: mail.body.slice(0, 40),
          body: mail.body,
          pictures: mail.pictures,
          links: mail.links,
          fonts: mail.fonts,
          answers: mail.answers,
        },
        ...{ unread: false, at: stamp(new Date()) },
      }
      if (op === 'send') sends.push(mail)
      if (!mail.lost) box[op === 'send' ? 'sent' : 'drafts'].unshift(made)
    }
  }

  let blocked = false
  const expired = new Set()
  const server = createServer(tls, async (request, response) => {
    if (blocked) return request.socket.destroy()
    const host = request.headers.host ?? ''
    hosts.add(host)
    const url = new URL(request.url ?? '/', `https://${host}`)
    const name = /(?:^|; )who=([a-z0-9]+)/.exec(request.headers.cookie ?? '')?.[1]
    const reply = (status, type, body, headers = {}) => {
      response.writeHead(status, { 'Content-Type': `${type}; charset=utf-8`, ...headers })
      response.end(body)
    }
    let text = ''
    for await (const part of request) text += part

    if (url.pathname === '/fixture/sign-in') {
      const form = new URLSearchParams(text)
      const who = (form.get('loginfmt') ?? '').split('@')[0]
      const next = new URL(form.get('next') ?? '/', `https://${host}`)
      expired.delete(who)
      return reply(302, 'text/plain', '', {
        // No end date on the first: like "stay signed in" that is off.
        'Set-Cookie': `who=${who}; Path=/; Secure; Max-Age=86400`,
        Location: next.href,
      })
    }
    if (url.pathname === '/fixture/slow.zip') {
      return reply(200, 'application/zip', 'zip', {
        'Content-Disposition': 'attachment; filename="report.zip"',
      })
    }
    if (url.pathname === '/fixture/to-http') {
      return reply(302, 'text/plain', '', { Location: 'http://plain.example.com/' })
    }
    // The sign-in of the provider is on another host than the mail, like the real ones.
    if (host === 'login.microsoftonline.com' || host === 'accounts.google.com') {
      const next = url.searchParams.get('continue') ?? 'https://outlook.office.com/mail/'
      const who = url.searchParams.get('who')
      const html = who ? choose(new URL(next).host, next, who) : signIn(new URL(next).host, next)
      return reply(200, 'text/html', html)
    }
    if (host.startsWith('outlook.') || host === 'mail.google.com') {
      if (!name || expired.has(name)) {
        const login =
          host === 'mail.google.com' ? 'accounts.google.com' : 'login.microsoftonline.com'
        const next = encodeURIComponent(url.href)
        return reply(302, 'text/plain', '', {
          Location: `https://${login}/?continue=${next}${name ? `&who=${name}` : ''}`,
        })
      }
      if (url.pathname === '/fixture/state') {
        return reply(200, 'application/json', JSON.stringify(user(name)))
      }
      if (url.pathname === '/fixture/logo.png') {
        response.writeHead(200, { 'Content-Type': 'image/png' })
        return response.end(Buffer.from(LOGO, 'base64'))
      }
      if (url.pathname === '/fixture/file') {
        return reply(200, 'application/pdf', `%PDF of ${url.searchParams.get('key')}`, {
          'Content-Disposition': 'attachment; filename="report.pdf"',
        })
      }
      if (url.pathname === '/fixture/act') {
        act(user(name), JSON.parse(text))
        return reply(200, 'application/json', '{}')
      }
      // A real web mail takes seconds to start.
      await sleep(options[name]?.wait ?? 0)
      const settings = JSON.stringify({ name, lang: 'en', ...options[name] })
      const html = page(host === 'mail.google.com' ? 'gmail.html' : 'outlook.html')
      return reply(200, 'text/html', html.replace('/*SETTINGS*/', `const settings = ${settings}`))
    }
    return reply(200, 'text/html', '<!doctype html><title>Elsewhere</title><p>Elsewhere')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: server.address().port,
    user,
    sends,
    hosts,
    /** The sign-in is still there, but the provider asks which account it is. */
    expire: (who) => expired.add(who),
    /** As if the connection is gone. */
    block: (on) => (blocked = on),
    stop: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}
