import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Both, weave } from './both'
import type { Transport } from './http'
import type { StreamSocket } from './stream'
import type { StreamEvent } from './types'

type Answer = unknown
type Routes = Record<string, Answer | ((body: Record<string, unknown>, url: URL) => Answer)>

/** One Atrium: answers what is in routes, and 404 for the rest. */
class Side implements Transport {
  asked: string[] = []
  down = false
  sockets: StreamSocket[] = []
  constructor(public routes: Routes) {}

  fetch: Transport['fetch'] = (path, { method, body }) => {
    this.asked.push(`${method} ${path}`)
    if (this.down) return Promise.reject(new TypeError('gone'))
    const url = new URL(path, 'http://x')
    const route = this.routes[`${method} ${url.pathname}`]
    if (route === undefined)
      return Promise.resolve(Response.json({ error: { code: 'not_found' } }, { status: 404 }))
    const sent = typeof body === 'string' ? (JSON.parse(body) as Record<string, unknown>) : {}
    const value: unknown =
      typeof route === 'function' ? (route as (b: unknown, u: URL) => unknown)(sent, url) : route
    return Promise.resolve(value instanceof Response ? value : Response.json(value))
  }

  listen = (): Promise<StreamSocket> => {
    const socket: StreamSocket = {
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      close: () => undefined,
    }
    this.sockets.push(socket)
    return Promise.resolve(socket)
  }

  say(type: string, data: unknown, seq = 1): void {
    this.sockets.at(-1)?.onmessage?.({ data: JSON.stringify({ type, data, seq }) })
  }
}

const account = (id: string, network: string) => ({ id, network, display_name: id })
const chat = (id: string, account_id: string) => ({ id, account_id })
const message = (id: string, chat_id: string, account_id: string, timestamp: number) => ({
  id,
  chat_id,
  account_id,
  timestamp,
  kind: 'text',
  text: id,
  attachments: [],
})

let main: Side
let aside: Side
let both: Both

const call = async (method: string, path: string, body?: unknown): Promise<Response> =>
  both.fetch(path, { method, headers: {}, body: body === undefined ? body : JSON.stringify(body) })
const get = async <T = never>(path: string): Promise<T> =>
  (await (await call('GET', path)).json()) as T
const ids = (list: { id: string }[]): string[] => list.map((x) => x.id)

beforeEach(() => {
  main = new Side({
    'GET /v1/accounts': [account('wa', 'whatsapp'), account('tg', 'telegram')],
    'GET /v1/chats': { chats: [chat('c1', 'wa')], next_cursor: '' },
    'GET /v1/networks': [{ id: 'whatsapp' }, { id: 'telegram' }],
  })
  aside = new Side({
    'GET /v1/accounts': [account('wa', 'whatsapp'), account('sc', 'snapchat')],
    // It still has the chats of the account that is on both.
    'GET /v1/chats': { chats: [chat('s1', 'sc'), chat('c1', 'wa')], next_cursor: '' },
    'GET /v1/networks': [{ id: 'whatsapp' }, { id: 'telegram' }, { id: 'snapchat' }],
  })
  both = new Both(main, aside, true)
})
afterEach(() => vi.useRealTimers())

describe('weave', () => {
  const at = (...times: number[]) => times.map((t) => message(`m${t}`, 'c', 'a', t)) as never[]
  it('leaves no gap where one side has more', () => {
    const page = weave(
      [
        { messages: at(50, 60), has_more: true },
        { messages: at(10, 55), has_more: false },
      ],
      'newest',
    )
    expect(ids(page.messages)).toEqual(['m50', 'm55', 'm60'])
    expect(page.has_more).toBe(true)
  })
  it('ends where the newer messages of one side are not there yet', () => {
    const page = weave(
      [
        { messages: at(1, 2), has_more: false, has_newer: true },
        { messages: at(1, 9), has_more: false },
      ],
      'after',
    )
    expect(ids(page.messages)).toEqual(['m1', 'm1', 'm2'])
    expect(page.has_newer).toBe(true)
  })
})

describe('lists', () => {
  it('has each account once, and says which are aside', async () => {
    expect(await get('/v1/accounts')).toEqual([
      account('wa', 'whatsapp'),
      account('tg', 'telegram'),
      { ...account('sc', 'snapchat'), aside: true },
    ])
    expect(ids((await get<{ chats: { id: string }[] }>('/v1/chats')).chats)).toEqual(['c1', 's1'])
  })

  it('goes on with each side until both have no more', async () => {
    const pages = (own: string) => (_: unknown, url: URL) => {
      const n = Number(url.searchParams.get('cursor') ?? 0)
      const last = own === 'wa' ? 2 : 1
      return { chats: [chat(`${own}${n}`, own)], next_cursor: n < last ? String(n + 1) : '' }
    }
    main.routes['GET /v1/chats'] = pages('wa')
    aside.routes['GET /v1/chats'] = pages('sc')
    const seen: string[] = []
    let cursor = ''
    do {
      const page = await get<{ chats: { id: string }[]; next_cursor?: string }>(
        `/v1/chats?limit=1&cursor=${encodeURIComponent(cursor)}`,
      )
      seen.push(...ids(page.chats))
      cursor = page.next_cursor ?? ''
    } while (cursor)
    expect(seen).toEqual(['wa0', 'sc0', 'wa1', 'sc1', 'wa2'])
  })

  it('shows main when aside does not answer', async () => {
    aside.down = true
    expect(ids(await get('/v1/accounts'))).toEqual(['wa', 'tg'])
    expect(ids((await get<{ chats: { id: string }[] }>('/v1/chats')).chats)).toEqual(['c1'])
  })

  it('does not hide that main is gone', async () => {
    main.down = true
    await expect(get('/v1/accounts')).rejects.toThrow('gone')
  })

  it('weaves messages of one person on both, and pages files of all chats', async () => {
    await get('/v1/chats')
    const feed = (side: string, times: number[]) => (_: unknown, url: URL) => {
      const n = Number(url.searchParams.get('cursor') || 0)
      const t = times[n]!
      return {
        messages: [message(`${side}${t}`, side, side, t)],
        next_cursor: n + 1 < times.length ? String(n + 1) : '',
      }
    }
    main.routes['GET /v1/messages'] = { messages: [message('a', 'c1', 'wa', 1)], has_more: false }
    aside.routes['GET /v1/messages'] = { messages: [message('b', 's1', 'sc', 2)], has_more: false }
    const page = await get<{ messages: { id: string }[] }>('/v1/messages?chat_ids=c1%2Cs1')
    expect(ids(page.messages)).toEqual(['a', 'b'])
    expect(main.asked.at(-1)).toBe('GET /v1/messages?chat_ids=c1')
    expect(aside.asked.at(-1)).toBe('GET /v1/messages?chat_ids=s1')

    main.routes['GET /v1/shared'] = feed('wa', [90, 50, 10])
    aside.routes['GET /v1/shared'] = feed('sc', [70, 60])
    const seen: string[] = []
    let cursor = ''
    do {
      const next = await get<{ messages: { id: string }[]; next_cursor: string }>(
        `/v1/shared?kind=media&cursor=${encodeURIComponent(cursor)}`,
      )
      seen.push(...ids(next.messages))
      cursor = next.next_cursor
    } while (cursor)
    expect(seen).toEqual(['wa90', 'sc70', 'sc60', 'wa50', 'wa10'])
  })

  it('joins what both know of a person', async () => {
    const identity = (account_id: string, network: string) => ({
      account_id,
      network,
      remote_id: 'r',
      name: 'Sam',
    })
    main.routes['GET /v1/contacts'] = [{ id: 'p', identities: [identity('wa', 'whatsapp')] }]
    aside.routes['GET /v1/contacts'] = [
      { id: 'p', identities: [identity('wa', 'whatsapp'), identity('sc', 'snapchat')] },
      { id: 'old', identities: [identity('wa', 'whatsapp')] },
    ]
    await get('/v1/accounts')
    const people = await get<{ id: string; identities: { account_id: string }[] }[]>('/v1/contacts')
    expect(ids(people)).toEqual(['p'])
    expect(people[0]?.identities.map((i) => i.account_id)).toEqual(['wa', 'sc'])
  })
})

describe('one thing', () => {
  it('shows the photo that was chosen last, on whichever side that account is', async () => {
    const person = (account_id: string, photo_at?: number) => ({
      id: 'p',
      avatar_url: `/${account_id}`,
      identities: [
        { account_id, network: account_id, remote_id: 'r', avatar_url: `/${account_id}`, photo_at },
      ],
    })
    main.routes['GET /v1/contacts'] = [person('wa')]
    aside.routes['GET /v1/contacts'] = [person('sc')]
    main.routes['PUT /v1/contacts/p/photo'] = ({ remote_id }: Record<string, unknown>) =>
      person('wa', remote_id ? 2 : undefined)
    aside.routes['PUT /v1/contacts/p/photo'] = ({ remote_id }: Record<string, unknown>) =>
      person('sc', remote_id ? 1 : undefined)
    await get('/v1/accounts')
    await get('/v1/contacts')
    const choose = async (body: object) =>
      ((await (await call('PUT', '/v1/contacts/p/photo', body)).json()) as { avatar_url: string })
        .avatar_url
    expect(await choose({ account_id: 'sc', remote_id: 'r' })).toBe('/sc')
    expect(await choose({ account_id: 'wa', remote_id: 'r' })).toBe('/wa')
    expect(await choose({ account_id: 'sc', remote_id: 'r' })).toBe('/wa') // the older of the two
    expect(await choose({})).toBe('/wa')
    expect(aside.asked.filter((a) => a.startsWith('PUT'))).toHaveLength(3)
  })
  it('does not take the suggestions or a merge for a person', async () => {
    const person = (id: string, account_id: string) => ({
      id,
      display_name: id,
      identities: [{ account_id, network: 'x', remote_id: id }],
    })
    main.routes['GET /v1/contacts/suggestions'] = [{ id: 'm', contact_ids: ['p1', 'p2'] }]
    main.routes['POST /v1/contacts/merge'] = person('p1', 'wa')
    aside.routes['GET /v1/contacts/suggestions'] = [{ id: 'a', contact_ids: ['q1', 'q2'] }]
    aside.routes['GET /v1/contacts'] = [person('q1', 'sc'), person('q2', 'sc')]
    expect(ids(await get('/v1/contacts/suggestions'))).toEqual(['m', 'a'])
    const res = await call('POST', '/v1/contacts/merge', { contact_ids: ['p1', 'p2'] })
    expect(((await res.json()) as { id: string }).id).toBe('p1')
    expect(aside.asked).not.toContain('POST /v1/contacts/merge')
  })
  it('goes to where the chat is', async () => {
    await get('/v1/chats')
    aside.routes['POST /v1/chats/s1/messages'] = message('new', 's1', 'sc', 5)
    main.routes['POST /v1/chats/c1/messages'] = message('new2', 'c1', 'wa', 5)
    expect((await call('POST', '/v1/chats/s1/messages', { text: 'hi' })).status).toBe(200)
    expect((await call('POST', '/v1/chats/c1/messages', { text: 'hi' })).status).toBe(200)
    expect(main.asked).not.toContain('POST /v1/chats/s1/messages')
    expect(aside.asked).not.toContain('POST /v1/chats/c1/messages')
    // The message that was sent is known as well.
    aside.routes['DELETE /v1/messages/new'] = {}
    expect((await call('DELETE', '/v1/messages/new')).status).toBe(200)
    expect(main.asked).not.toContain('DELETE /v1/messages/new')
  })

  it('asks aside for what main does not have', async () => {
    aside.routes['GET /v1/media/photo'] = {}
    expect((await call('GET', '/v1/media/photo')).status).toBe(200)
    expect((await call('GET', '/v1/media/nowhere')).status).toBe(404)
  })

  it('changes chats on both, and says which failed', async () => {
    await get('/v1/chats')
    main.routes['PATCH /v1/chats'] = (b: Record<string, unknown>) => ({
      results: (b.ids as string[]).map((id) => ({ id, ok: true })),
    })
    const res = await call('PATCH', '/v1/chats', { ids: ['c1', 's1'], patch: { archived: true } })
    expect(await res.json()).toEqual({
      results: [
        { id: 'c1', ok: true },
        { id: 's1', ok: false, error: 'offline' },
      ],
    })
  })

  it('keeps the mark on an account that got a name', async () => {
    await get('/v1/accounts')
    aside.routes['PATCH /v1/accounts/sc'] = account('sc', 'snapchat')
    const res = await call('PATCH', '/v1/accounts/sc', { custom_name: 'me' })
    expect(await res.json()).toMatchObject({ id: 'sc', aside: true })
  })

  it('connects a network where it works', async () => {
    const step = (body: Record<string, unknown>) => ({
      login_id: `l-${String(body.network)}`,
      body,
    })
    main.routes['POST /v1/logins'] = step
    aside.routes['POST /v1/logins'] = step
    const where = async (body: unknown): Promise<string> => {
      main.asked = []
      const res = (await (await call('POST', '/v1/logins', body)).json()) as { body: object }
      expect(res.body).not.toHaveProperty('aside')
      return main.asked.includes('POST /v1/logins') ? 'main' : 'aside'
    }
    expect(await where({ network: 'whatsapp' })).toBe('main')
    expect(await where({ network: 'snapchat' })).toBe('aside')
    expect(await where({ network: 'whatsapp', aside: true })).toBe('aside')
    aside.routes['POST /v1/logins/l-snapchat/wait'] = { login_id: 'l-snapchat' }
    await call('POST', '/v1/logins/l-snapchat/wait', {})
    expect(main.asked).not.toContain('POST /v1/logins/l-snapchat/wait')
  })

  it('sends a forwarded message anew on the other side', async () => {
    await get('/v1/chats')
    main.routes['GET /v1/messages/m'] = message('m', 'c1', 'wa', 1)
    const sent: unknown[] = []
    aside.routes['POST /v1/chats/s1/messages'] = (b: Record<string, unknown>) => {
      sent.push(b)
      return message('n', 's1', 'sc', 2)
    }
    const res = await call('POST', '/v1/messages/m/forward', { chat_id: 's1', client_txn_id: 't' })
    expect(res.status).toBe(200)
    expect(sent).toEqual([{ text: 'm', client_txn_id: 't' }])
  })
})

describe('events', () => {
  const start = async (): Promise<StreamEvent[]> => {
    const events: StreamEvent[] = []
    both.stream({ onStatus: () => undefined, onEvent: (e) => events.push(e) })
    await vi.waitFor(() => expect(aside.sockets).toHaveLength(1))
    main.say('hello', {}, 7)
    aside.say('hello', {}, 3)
    await get('/v1/chats')
    events.length = 0
    return events
  }
  const types = (events: StreamEvent[]): string[] => events.map((e) => e.type)

  it('passes on what is about the accounts of aside, and nothing twice', async () => {
    const events = await start()
    main.say('message.upserted', message('a', 'c1', 'wa', 1), 8)
    aside.say('message.upserted', message('a', 'c1', 'wa', 1), 4)
    aside.say('message.upserted', message('b', 's1', 'sc', 1), 5)
    aside.say('typing', { chat_id: 'c1' }, 6)
    aside.say('typing', { chat_id: 's1' }, 7)
    aside.say('sync.status', {}, 8)
    expect(types(events)).toEqual(['message.upserted', 'message.upserted', 'typing'])
  })

  it('tells everyone who listens', async () => {
    const events = await start()
    const others: StreamEvent[] = []
    const other = both.stream({ onStatus: () => undefined, onEvent: (e) => others.push(e) })
    aside.say('chat.updated', chat('s1', 'sc'), 4)
    other.close()
    aside.say('chat.updated', chat('s1', 'sc'), 5)
    expect([events.length, others.length]).toEqual([2, 1])
  })

  it('loads again when an account comes in, or when aside is back', async () => {
    const events = await start()
    aside.say('account.updated', account('sig', 'signal'), 4)
    await Promise.resolve()
    expect(types(events)).toEqual(['account.updated', 'hello'])
    expect(events[0]?.data).toMatchObject({ aside: true })
    aside.down = true
    await get('/v1/chats')
    aside.down = false
    aside.say('hello', {}, 5)
    expect(types(events)).toEqual(['account.updated', 'hello', 'hello'])
  })

  it('goes on without aside', async () => {
    const events = await start()
    both.setAside(null)
    expect(events.at(-1)).toMatchObject({ type: 'hello', data: { resync: true } })
    expect(ids(await get('/v1/accounts'))).toEqual(['wa', 'tg'])
  })
})
