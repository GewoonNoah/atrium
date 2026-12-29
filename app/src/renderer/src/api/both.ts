import type { StreamHandle, StreamHandlers } from './client'
import type { Transport } from './http'
import { chosenPhoto } from '@/lib/personPhoto'
import { openReconnectingStream } from './stream'
import type {
  Account,
  Chat,
  Contact,
  ContactCard,
  HistoryAnswer,
  HistoryImport,
  MergeSuggestion,
  Message,
  Network,
  Reminder,
  Scheduled,
  SearchResult,
  StreamEvent,
} from './types'

/**
 * The chats of two Atriums in one list: `main`, such as the cloud, and `aside`, a computer with
 * networks of its own. The app and the browser version both use it, and the rest of the UI sees one
 * Atrium. Lists come from both, and what is about one chat goes to where that chat is.
 *
 * An id says the same on every Atrium: it is made of the network and the account. So an account
 * that is connected on both has one id, and only the one of `main` counts. Labels, reminders and
 * merged contacts are kept the same by sync. Settings and anything else are those of `main`.
 */

type Init = Parameters<Transport['fetch']>[1]

/** A computer that sleeps must not hold up the chats of the cloud. */
const ASIDE_WAIT_MS = 8000
/** How long the first lists wait for the stream of `aside`, so that nothing falls in between. */
const STREAM_WAIT_MS = 2000

const PREFIX = 'both:'
/** Of a list that has no more pages on one side. */
const NO_MORE = '-'

/** Paths about one thing, which is on one of the two. */
const ONE = /^\/v1\/(?:chats|messages|accounts|scheduled|reminders|logins|calls)\/([^/]+)/
const MEDIA = /^\/v1\/media\/[^/]+/
const CONTACT = /^\/v1\/contacts\/(?!(?:suggestions|merge)$)([^/]+)(\/unmerge|\/photo)?$/
/** Both have to know: aside keeps a copy of it, or does its own part of the work. */
const TELL_BOTH =
  /^(PUT|DELETE) \/v1\/labels\/|^PUT \/v1\/(alert-words|keep|typed)$|^POST \/v1\/(here|statuses\/(refresh|seen)|contacts\/suggestions\/[^/]+\/dismiss)$/

interface ChatPage {
  chats: Chat[]
  next_cursor?: string
}

interface MessagePage {
  messages: Message[]
  has_more: boolean
  has_newer?: boolean
}

interface Feed {
  messages: Message[]
  next_cursor: string
}

/** Where a list of messages of both is: the cursor of each side, and what was read too far. */
interface Place {
  /** Null when that side has no more. */
  cursors: [string | null, string | null]
  left: [Message[], Message[]]
}

const answer = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

const refused = (code: string, message: string): Response =>
  answer({ error: { code, message } }, 400)

const jsonOf = <T>(res: Response): Promise<T> => res.json() as Promise<T>

function bodyOf<T>(init: Init): Partial<T> {
  try {
    return typeof init.body === 'string' ? (JSON.parse(init.body) as Partial<T>) : {}
  } catch {
    return {}
  }
}

/** The same address with other values; null takes one out. */
function withParams(url: URL, change: Record<string, string | null>): string {
  const params = new URLSearchParams(url.search)
  for (const [key, value] of Object.entries(change)) {
    if (value === null) params.delete(key)
    else params.set(key, value)
  }
  const query = params.toString()
  return query ? `${url.pathname}?${query}` : url.pathname
}

const listed = (value: string | null): string[] => (value ?? '').split(',').filter(Boolean)

/**
 * One window on the messages of two sides. Where a side has more than it gave, the window ends
 * there: messages of the other side from beyond it would leave a gap.
 */
export function weave(
  pages: readonly MessagePage[],
  way: 'newest' | 'after' | 'around',
): MessagePage {
  const times = (p: MessagePage): number[] => p.messages.map((m) => m.timestamp)
  const from =
    way === 'after'
      ? -Infinity
      : Math.max(
          -Infinity,
          ...pages.filter((p) => p.has_more && p.messages.length).map((p) => Math.min(...times(p))),
        )
  const to =
    way === 'newest'
      ? Infinity
      : Math.min(
          Infinity,
          ...pages
            .filter((p) => p.has_newer && p.messages.length)
            .map((p) => Math.max(...times(p))),
        )
  const all = pages.flatMap((p) => p.messages).sort((a, b) => a.timestamp - b.timestamp)
  return {
    messages: all.filter((m) => m.timestamp >= from && m.timestamp <= to),
    has_more: pages.some((p) => p.has_more) || all.some((m) => m.timestamp < from),
    has_newer: pages.some((p) => p.has_newer) || all.some((m) => m.timestamp > to),
  }
}

export class Both implements Transport {
  /** The accounts that only aside has. */
  private mine = new Map<string, Account>()
  /** The network of each account of main. */
  private theirs = new Map<string, string>()
  /** Ids of what is on aside. Not complete: what is not here is asked of main first. */
  private known = new Set<string>()
  private people: [Map<string, Contact>, Map<string, Contact>] = [new Map(), new Map()]
  private hints: [MergeSuggestion[], MergeSuggestion[]] = [[], []]
  /** Networks that can only be connected on aside. */
  private ownNetworks: Set<string> | null = null
  private looked: Promise<boolean> | null = null
  private places = new Map<string, Place>()
  private lastPlace = 0

  /** The chats and the settings each listen for themselves. */
  private listeners = new Set<StreamHandlers>()
  /** Whether the accounts of both were read. */
  private counted = false
  private asideStream: StreamHandle | null = null
  private streamReady: Promise<void> = Promise.resolve()
  /** Aside did not answer, so something of it is missing on the screen. */
  private behind = false

  constructor(
    private readonly main: Transport,
    private aside: Transport | null,
    /** Whether networks can be connected on aside from here. */
    private readonly connects: boolean,
  ) {}

  listen: Transport['listen'] = (since) => this.main.listen(since)

  /** Another computer takes the place of aside, or none. What is on the screen loads again. */
  setAside(to: Transport | null): void {
    if (to === this.aside) return
    this.asideStream?.close()
    this.asideStream = null
    this.aside = to
    this.mine.clear()
    this.known.clear()
    this.people[1].clear()
    this.hints[1] = []
    this.places.clear()
    this.ownNetworks = null
    this.looked = null
    this.counted = false
    this.behind = false
    this.openAside()
    this.reload()
  }

  // ---- requests ------------------------------------------------------------------------------

  fetch: Transport['fetch'] = async (path, init) => {
    const aside = this.aside
    if (!aside) return this.main.fetch(path, init)
    const url = new URL(path, 'http://atrium')
    const route = `${init.method} ${url.pathname}`
    if (route === 'GET /v1/accounts') return this.accounts(init)
    const single = ONE.exec(url.pathname)?.[1]
    if (single === undefined && !MEDIA.test(url.pathname) && !this.isShared(route))
      return this.main.fetch(path, init)
    // Without the accounts of main nobody can say what is there twice.
    if (!(await this.ready())) return this.main.fetch(path, init)

    if (/^POST \/v1\/messages\/[^/]+\/forward$/.test(route)) {
      const to = bodyOf<{ chat_id: string }>(init).chat_id ?? ''
      const id = decodeURIComponent(single ?? '')
      if (this.known.has(id) !== this.known.has(to)) return this.carry(id, to, init)
    }
    if (route.startsWith('PUT /v1/reminders/')) {
      const { chat_id } = bodyOf<Reminder>(init)
      if (chat_id && this.known.has(chat_id)) return this.learned(aside.fetch(path, init))
    }
    if (single !== undefined || MEDIA.test(url.pathname))
      return this.one(path, init, decodeURIComponent(single ?? ''))
    if (TELL_BOTH.test(route)) return this.tellBoth(path, init)
    if (CONTACT.test(url.pathname)) return this.contact(path, url, init)
    switch (route) {
      case 'GET /v1/networks':
        return this.networks(init)
      case 'GET /v1/chats':
        return this.chats(url, init)
      case 'PATCH /v1/chats':
        return this.patchChats(init)
      case 'GET /v1/messages':
        return this.messages(url, init)
      case 'GET /v1/shared':
      case 'GET /v1/calls/history':
        return this.feed(url, init)
      case 'GET /v1/search':
        return this.search(url, init)
      case 'GET /v1/contacts':
        return this.contacts(path, init)
      case 'POST /v1/contacts/merge':
        return this.mergeContacts(path, init)
      case 'GET /v1/contacts/suggestions':
        return this.suggestions(path, init)
      case 'GET /v1/reminders':
        return this.ofChats<Reminder>(path, init)
      case 'GET /v1/scheduled':
        return this.ofChats<Scheduled>(path, init)
      case 'GET /v1/calls':
      case 'GET /v1/bookmarks':
        return this.ofAccounts(path, init)
      case 'GET /v1/statuses/seen':
        return this.seen(path, init)
      case 'GET /v1/stats/chats':
        return this.stats(url, init)
      case 'GET /v1/history':
      case 'POST /v1/history':
        return this.history(path, init)
      case 'GET /v1/style':
      case 'PUT /v1/style': {
        const id = url.searchParams.get('chat_id') ?? bodyOf<{ chat_id: string }>(init).chat_id
        return (id && this.known.has(id) ? aside : this.main).fetch(path, init)
      }
      case 'POST /v1/logins':
        return this.login(path, init)
    }
    return this.main.fetch(path, init)
  }

  private isShared(route: string): boolean {
    return (
      TELL_BOTH.test(route) ||
      /^(GET|PATCH) \/v1\/chats$|^(GET|PATCH|POST|PUT) \/v1\/contacts(\/|$)|^(GET|POST) \/v1\/history$|^(GET|PUT) \/v1\/style$|^POST \/v1\/logins$/.test(
        route,
      ) ||
      /^GET \/v1\/(networks|messages|shared|calls|calls\/history|search|reminders|scheduled|bookmarks|statuses\/seen|stats\/chats)$/.test(
        route,
      )
    )
  }

  /** Something of aside, or null when it does not answer: the rest then goes on without it. */
  private async read<T>(path: string, init: Partial<Init> = {}): Promise<T | null> {
    const aside = this.aside
    if (!aside) return null
    const late = AbortSignal.timeout(ASIDE_WAIT_MS)
    try {
      await this.streamReady
      const signal = init.signal ? AbortSignal.any([init.signal, late]) : late
      const res = await aside.fetch(path, { method: 'GET', headers: {}, ...init, signal })
      if (this.aside !== aside) return null // another one took its place meanwhile
      // An answer that says no is an answer; asking again would not help.
      return res.ok && res.status !== 204 ? await jsonOf<T>(res) : null
    } catch {
      if (!init.signal?.aborted && this.aside === aside) this.behind = true
      return null
    }
  }

  private ready(): Promise<boolean> {
    if (this.looked) return this.looked
    const looked = this.accounts({ method: 'GET', headers: {} }).then(
      (res) => res.ok,
      () => false,
    )
    this.looked = looked
    void looked.then((ok) => {
      if (!ok && this.looked === looked) this.looked = null
    })
    return looked
  }

  private async accounts(init: Init): Promise<Response> {
    const [res, own] = await Promise.all([
      this.main.fetch('/v1/accounts', init),
      this.read<Account[]>('/v1/accounts', { signal: init.signal }),
    ])
    if (!res.ok) return res
    const list = await jsonOf<Account[]>(res)
    this.theirs = new Map(list.map((a) => [a.id, a.network]))
    if (own) {
      this.mine.clear()
      for (const a of own) if (!this.theirs.has(a.id)) this.mine.set(a.id, { ...a, aside: true })
      this.learn([...this.mine.values()])
    }
    this.looked = Promise.resolve(true)
    this.counted = true
    return answer([...list, ...this.mine.values()])
  }

  /** What has an id of its own is on one side. When main does not know it, aside may. */
  private async one(path: string, init: Init, id: string): Promise<Response> {
    const { aside } = this
    if (aside && this.known.has(id)) return this.learned(aside.fetch(path, init))
    const res = await this.main.fetch(path, init)
    if (res.status !== 404 || !aside) return res
    const other = await aside.fetch(path, init).catch(() => res)
    return other.ok ? this.learned(other) : res
  }

  private async learned(from: Promise<Response> | Response): Promise<Response> {
    const res = await from
    if (!res.ok || !res.headers.get('Content-Type')?.startsWith('application/json')) return res
    const text = await res.text()
    if (!text) return res
    const value = JSON.parse(text) as unknown
    this.learn(value)
    const { id } = (value ?? {}) as { id?: string }
    // An account that was renamed or connected again takes the place of the old one in the UI.
    if (id && this.mine.has(id)) return answer({ ...(value as Account), aside: true }, res.status)
    return new Response(text, { status: res.status, headers: res.headers })
  }

  private learn(value: unknown): void {
    if (Array.isArray(value)) return value.forEach((v) => this.learn(v))
    const { id, login_id } = (value ?? {}) as { id?: unknown; login_id?: unknown }
    if (typeof id === 'string') this.known.add(id)
    if (typeof login_id === 'string') this.known.add(login_id)
  }

  private async tellBoth(path: string, init: Init): Promise<Response> {
    const [res] = await Promise.all([this.main.fetch(path, init), this.read(path, init)])
    return res
  }

  private async networks(init: Init): Promise<Response> {
    const res = await this.main.fetch('/v1/networks', init)
    if (!res.ok || !this.connects) return res
    const list = await jsonOf<Network[]>(res)
    const there = new Set(list.map((n) => n.id))
    const own = ((await this.read<Network[]>('/v1/networks')) ?? []).filter((n) => !there.has(n.id))
    this.ownNetworks = new Set(own.map((n) => n.id))
    return answer([...list, ...own.map((n) => ({ ...n, aside: true }))])
  }

  /** A network that main does not have is connected on aside, and so is one that is there already. */
  private async login(path: string, init: Init): Promise<Response> {
    const { aside: wanted, ...body } = bodyOf<{
      network: string
      account_id: string
      aside: boolean
    }>(init)
    const { aside, connects } = this
    if (!aside || !connects) return this.main.fetch(path, init)
    if (!this.ownNetworks) await this.networks({ method: 'GET', headers: {} })
    const there =
      wanted || this.mine.has(body.account_id ?? '') || this.ownNetworks?.has(body.network ?? '')
    const plain = { ...init, body: JSON.stringify(body) }
    return there ? this.learned(aside.fetch(path, plain)) : this.main.fetch(path, plain)
  }

  private ownChats(chats: readonly Chat[] | undefined): Chat[] {
    const own = (chats ?? []).filter((c) => this.mine.has(c.account_id))
    this.learn(own)
    return own
  }

  private ownMessages<T extends { account_id: string }>(list: readonly T[] | undefined): T[] {
    const own = (list ?? []).filter((m) => this.mine.has(m.account_id))
    this.learn(own)
    return own
  }

  private async chats(url: URL, init: Init): Promise<Response> {
    const cursor = url.searchParams.get('cursor') ?? ''
    const [a, b] = cursor.startsWith(PREFIX)
      ? cursor.slice(PREFIX.length).split(':').map(decodeURIComponent)
      : [cursor, '']
    const at = (c = ''): string => withParams(url, { cursor: c || null })
    const [res, own] = await Promise.all([
      a === NO_MORE ? null : this.main.fetch(at(a), init),
      b === NO_MORE ? null : this.read<ChatPage>(at(b), init),
    ])
    if (res && !res.ok) return res
    const page = res && (await jsonOf<ChatPage>(res))
    const next = [page?.next_cursor || NO_MORE, own?.next_cursor || NO_MORE]
    return answer({
      chats: [...(page?.chats ?? []), ...this.ownChats(own?.chats)],
      next_cursor: next.every((c) => c === NO_MORE)
        ? undefined
        : PREFIX + next.map(encodeURIComponent).join(':'),
    } satisfies ChatPage)
  }

  /** The ids of main and those of aside. */
  private split(ids: readonly string[]): [string[], string[]] {
    return [ids.filter((id) => !this.known.has(id)), ids.filter((id) => this.known.has(id))]
  }

  private async patchChats(init: Init): Promise<Response> {
    const { ids = [], patch } = bodyOf<{ ids: string[]; patch: unknown }>(init)
    const [there, own] = this.split(ids)
    const { aside } = this
    const sent = (to: Transport, some: string[]): Promise<Response> =>
      to.fetch('/v1/chats', { ...init, body: JSON.stringify({ ids: some, patch }) })
    if (!own.length || !aside) return sent(this.main, ids)
    if (!there.length) return sent(aside, own)
    type Results = { results: { id: string; ok: boolean; error?: string }[] }
    // One side can fail while the other did it: each chat says how it went.
    const each = await Promise.all(
      [sent(this.main, there), sent(aside, own)].map(async (sending, i) => {
        try {
          const res = await sending
          if (res.ok) return (await jsonOf<Results>(res)).results
        } catch {
          // as below
        }
        return (i ? own : there).map((id) => ({ id, ok: false, error: 'offline' }))
      }),
    )
    return answer({ results: each.flat() } satisfies Results)
  }

  private async messages(url: URL, init: Init): Promise<Response> {
    const [there, own] = this.split(listed(url.searchParams.get('chat_ids')))
    const of = (ids: string[]): string => withParams(url, { chat_ids: ids.join(',') })
    const { aside } = this
    if (!own.length || !aside) return this.main.fetch(of(there), init)
    if (!there.length) return this.learnedMessages(aside.fetch(of(own), init))
    const [res, page] = await Promise.all([
      this.main.fetch(of(there), init),
      this.read<MessagePage>(of(own), init),
    ])
    if (!res.ok || !page) return res
    this.learn(page.messages)
    const way = url.searchParams.has('after')
      ? 'after'
      : url.searchParams.has('around')
        ? 'around'
        : 'newest'
    return answer(weave([await jsonOf<MessagePage>(res), page], way))
  }

  private async learnedMessages(from: Promise<Response>): Promise<Response> {
    const res = await from
    if (!res.ok) return res
    const page = await jsonOf<MessagePage>(res)
    this.learn(page.messages)
    return answer(page)
  }

  /** Messages of all chats, newest first and in pages. */
  private async feed(url: URL, init: Init): Promise<Response> {
    const { aside } = this
    const cursor = url.searchParams.get('cursor') ?? ''
    const ids = listed(url.searchParams.get('chat_ids'))
    const [there, own] = this.split(ids)
    if (!aside || (ids.length > 0 && !own.length)) return this.main.fetch(withParams(url, {}), init)
    const start: Place = {
      cursors: [ids.length && !there.length ? null : '', ''],
      left: [[], []],
    }
    const was = cursor ? this.places.get(cursor) : start
    if (!was) return this.main.fetch(withParams(url, {}), init)
    const { cursors, left }: Place = { cursors: [...was.cursors], left: [...was.left] }
    for (const side of [0, 1] as const) {
      // A page can be empty and still have a next one.
      while (!left[side].length && cursors[side] !== null) {
        const some = side ? own : there
        const path = withParams(url, {
          cursor: cursors[side] || null,
          chat_ids: some.length ? some.join(',') : null,
        })
        let page: Feed | null
        if (side) page = await this.read<Feed>(path, init)
        else {
          const res = await this.main.fetch(path, init)
          if (!res.ok) return res
          page = await jsonOf<Feed>(res)
        }
        left[side] = side ? this.ownMessages(page?.messages) : (page?.messages ?? [])
        cursors[side] = page?.next_cursor || null
      }
    }
    const from = Math.max(
      ...([0, 1] as const).map((i) =>
        cursors[i] === null ? -Infinity : (left[i].at(-1)?.timestamp ?? -Infinity),
      ),
    )
    const messages = left
      .flatMap((l) => l.filter((m) => m.timestamp >= from))
      .sort((a, b) => b.timestamp - a.timestamp)
    const rest = left.map((l) => l.filter((m) => m.timestamp < from)) as Place['left']
    let next = ''
    if (cursors.some((c) => c !== null) || rest.some((l) => l.length)) {
      this.lastPlace += 1
      next = `${PREFIX}${this.lastPlace}`
      this.places.set(next, { cursors, left: rest })
    }
    return answer({ messages, next_cursor: next } satisfies Feed)
  }

  private async search(url: URL, init: Init): Promise<Response> {
    const ids = listed(url.searchParams.get('chat_ids'))
    const [there, own] = this.split(ids)
    const of = (some: string[]): string =>
      withParams(url, { chat_ids: some.length ? some.join(',') : null })
    const none: SearchResult = { chats: [], contacts: [], messages: [] }
    const [res, found] = await Promise.all([
      ids.length && !there.length ? null : this.main.fetch(of(there), init),
      ids.length && !own.length ? null : this.read<SearchResult>(of(own), init),
    ])
    if (res && !res.ok) return res
    const first = res ? await jsonOf<SearchResult>(res) : none
    return answer({
      chats: [...first.chats, ...this.ownChats(found?.chats)],
      contacts: this.together(first.contacts, found?.contacts ?? []),
      messages: [...first.messages, ...this.ownMessages(found?.messages)].sort(
        (a, b) => b.timestamp - a.timestamp,
      ),
    } satisfies SearchResult)
  }

  private async ofAccounts(path: string, init: Init): Promise<Response> {
    const [res, own] = await Promise.all([
      this.main.fetch(path, init),
      this.read<{ account_id: string }[]>(path, init),
    ])
    return res.ok
      ? answer([...(await jsonOf<unknown[]>(res)), ...this.ownMessages(own ?? [])])
      : res
  }

  /** Sync brings these to both, also for chats that only main shows. */
  private async ofChats<T extends { id: string; chat_id: string }>(
    path: string,
    init: Init,
  ): Promise<Response> {
    const [res, own] = await Promise.all([this.main.fetch(path, init), this.read<T[]>(path, init)])
    if (!res.ok) return res
    const list = await jsonOf<T[]>(res)
    const there = new Set(list.map((x) => x.id))
    const rest = (own ?? []).filter((x) => !there.has(x.id))
    const here = await Promise.all(rest.map((x) => this.hasChat(x.chat_id)))
    const mine = rest.filter((_, i) => here[i])
    this.learn(mine)
    return answer([...list, ...mine])
  }

  private async hasChat(id: string): Promise<boolean> {
    if (this.known.has(id)) return true
    const chat = await this.read<Chat>(`/v1/chats/${encodeURIComponent(id)}`)
    return !!chat && this.ownChats([chat]).length > 0
  }

  private async seen(path: string, init: Init): Promise<Response> {
    type Seen = { seen: Record<string, number> }
    const [res, own] = await Promise.all([this.main.fetch(path, init), this.read<Seen>(path, init)])
    if (!res.ok || !own) return res
    const { seen } = await jsonOf<Seen>(res)
    for (const [id, at] of Object.entries(own.seen)) seen[id] = Math.max(seen[id] ?? 0, at)
    return answer({ seen } satisfies Seen)
  }

  /** These cannot be added up (such as how fast somebody answers), so one side tells them. */
  private stats(url: URL, init: Init): Promise<Response> {
    const [there, own] = this.split(url.searchParams.getAll('chat_id'))
    const side = there.length || !this.aside ? this.main : this.aside
    const params = new URLSearchParams((there.length ? there : own).map((id) => ['chat_id', id]))
    return side.fetch(`${url.pathname}?${params}`, init)
  }

  /** Whether only aside has accounts of this network. */
  private isOwnNetwork(network: string): boolean {
    const own = [...this.mine.values()].some((a) => a.network === network)
    return own && ![...this.theirs.values()].includes(network)
  }

  private async history(path: string, init: Init): Promise<Response> {
    const { network = '' } = bodyOf<HistoryImport>(init)
    const get: Init = { method: 'GET', headers: {}, signal: init.signal }
    const there = this.isOwnNetwork(network)
    const res = await this.main.fetch(path, there ? get : init)
    if (!res.ok) return res
    const list = await jsonOf<HistoryAnswer>(res)
    const own = await this.read<HistoryAnswer>(path, there ? init : get)
    const more = (own?.networks ?? []).filter((n) => this.isOwnNetwork(n.network))
    return answer({ ...list, networks: list.networks && [...list.networks, ...more] })
  }

  // ---- people --------------------------------------------------------------------------------

  /** A person can be known on both, each with the networks that are connected there. */
  private person(id: string): Contact | null {
    const [a, b] = [this.people[0].get(id), this.people[1].get(id)]
    if (!a || !b) return a ?? b ?? null
    const has = new Set(a.identities.map((i) => `${i.account_id}|${i.network}|${i.remote_id}`))
    const more = b.identities.filter((i) => !has.has(`${i.account_id}|${i.network}|${i.remote_id}`))
    const identities = [...a.identities, ...more]
    return {
      ...a,
      avatar_url: chosenPhoto(identities)?.avatar_url || a.avatar_url || b.avatar_url,
      identities,
    }
  }

  private meet(side: 0 | 1, contact: Contact): boolean {
    if (side) {
      const identities = contact.identities.filter((i) => this.mine.has(i.account_id))
      if (!identities.length) {
        this.people[1].delete(contact.id)
        return false
      }
      contact = { ...contact, identities }
    }
    this.people[side].set(contact.id, contact)
    return true
  }

  private together(there: readonly Contact[], own: readonly Contact[]): Contact[] {
    for (const c of there) this.meet(0, c)
    const mine = own.filter((c) => this.meet(1, c))
    const ids = new Set([...there, ...mine].map((c) => c.id))
    return [...ids].map((id) => this.person(id)).filter((c) => c !== null)
  }

  private async contacts(path: string, init: Init): Promise<Response> {
    const [res, own] = await Promise.all([
      this.main.fetch(path, init),
      this.read<Contact[]>(path, init),
    ])
    return res.ok ? answer(this.together(await jsonOf<Contact[]>(res), own ?? [])) : res
  }

  private async contact(path: string, url: URL, init: Init): Promise<Response> {
    const { aside } = this
    const { account_id } = bodyOf<{ account_id: string }>(init)
    if (account_id) {
      const own = !!aside && this.mine.has(account_id)
      const res = await (own ? aside : this.main).fetch(path, init)
      if (!res.ok || !url.pathname.endsWith('/photo')) return res
      const contact = await jsonOf<Contact>(res)
      this.meet(own ? 1 : 0, contact)
      return answer(this.person(contact.id))
    }
    const [res, own] = await Promise.all([
      this.main.fetch(path, init),
      this.read<Contact>(path, init),
    ])
    if (own) this.meet(1, own)
    if (res.ok) this.meet(0, await jsonOf<Contact>(res))
    else if (res.status !== 404 || !own) return res
    const id = decodeURIComponent(CONTACT.exec(url.pathname)?.[1] ?? '')
    return answer(this.person(id))
  }

  private async mergeContacts(path: string, init: Init): Promise<Response> {
    const res = await this.main.fetch(path, init)
    if (res.status !== 404) return res
    const own = await this.aside?.fetch(path, init)
    if (own && own.status !== 404) return own
    return refused(
      'elsewhere',
      'One of them is in the Cloud and the other on your computer. Atrium cannot put those together yet.',
    )
  }

  private bothHints(): MergeSuggestion[] {
    const ids = new Set(this.hints[0].map((s) => s.id))
    const own = this.hints[1].filter(
      (s) => !ids.has(s.id) && s.contact_ids.every((id) => this.people[1].has(id)),
    )
    return [...this.hints[0], ...own]
  }

  private async suggestions(path: string, init: Init): Promise<Response> {
    const [res, own, people] = await Promise.all([
      this.main.fetch(path, init),
      this.read<MergeSuggestion[]>(path, init),
      this.people[1].size ? null : this.read<Contact[]>('/v1/contacts?limit=1000'),
    ])
    if (!res.ok) return res
    for (const c of people ?? []) this.meet(1, c)
    this.hints = [await jsonOf<MergeSuggestion[]>(res), own ?? []]
    return answer(this.bothHints())
  }

  // ---- from one to the other -----------------------------------------------------------------

  /** Forwards a message to a chat on the other side, which does not have it: it is sent anew. */
  private async carry(id: string, chatId: string, init: Init): Promise<Response> {
    const { aside } = this
    if (!aside) return this.main.fetch(`/v1/messages/${encodeURIComponent(id)}/forward`, init)
    const [from, to] = this.known.has(id) ? [aside, this.main] : [this.main, aside]
    const got = await from.fetch(`/v1/messages/${encodeURIComponent(id)}`, {
      method: 'GET',
      headers: {},
    })
    if (!got.ok) return got
    const m = await jsonOf<Message & { contacts?: ContactCard[] }>(got)
    const { client_txn_id: txn = '' } = bodyOf<{ client_txn_id: string }>(init)
    const chat = `/v1/chats/${encodeURIComponent(chatId)}`
    const post = (path: string, body: unknown): Promise<Response> =>
      to.fetch(chat + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    const sent = (res: Response): Response | Promise<Response> =>
      to === aside ? this.learned(res) : res
    if (m.deleted || !['text', 'media', 'location', 'contact'].includes(m.kind))
      return refused('bad_request', 'This message cannot be forwarded')
    if (m.contacts?.length)
      return sent(await post('/contacts', { contacts: m.contacts, client_txn_id: txn }))
    if (m.location) {
      const { lat, lng } = m.location
      const text = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=16/${lat}/${lng}`
      return sent(await post('/messages', { text, client_txn_id: txn }))
    }
    if (!m.attachments.length)
      return sent(await post('/messages', { text: m.text, client_txn_id: txn }))
    if (m.attachments.some((a) => a.state || !a.url))
      return refused('bad_request', 'Download the file first, then forward it')
    let last: Response | null = null
    for (const [i, a] of m.attachments.entries()) {
      const file = await from.fetch(a.url, { method: 'GET', headers: {} })
      if (!file.ok) return file
      const form = new FormData()
      if (i === 0) {
        form.set('caption', m.text)
        form.set('client_txn_id', txn)
      } else form.set('client_txn_id', `${txn}-${i}`)
      if (a.kind === 'sticker') form.set('sticker', 'true')
      if (a.voice) form.set('voice', 'true')
      if (a.duration_ms) form.set('duration_ms', String(a.duration_ms))
      if (a.waveform) form.set('waveform', JSON.stringify(a.waveform))
      if (a.width) form.set('width', String(a.width))
      if (a.height) form.set('height', String(a.height))
      form.set('file', new File([await file.blob()], a.name, { type: a.mime }))
      last = await to.fetch(`${chat}/messages`, { method: 'POST', headers: {}, body: form })
      if (!last.ok) return last
    }
    return sent(last!)
  }

  // ---- events --------------------------------------------------------------------------------

  stream = (handlers: StreamHandlers): StreamHandle => {
    this.listeners.add(handlers)
    const main = openReconnectingStream((since) => this.main.listen(since), {
      onStatus: handlers.onStatus,
      onEvent: (event) => {
        const next = this.aside ? this.fromMain(event) : event
        if (next) handlers.onEvent(next)
      },
    })
    this.openAside()
    return {
      close: () => {
        main.close()
        this.listeners.delete(handlers)
        if (this.listeners.size) return
        this.asideStream?.close()
        this.asideStream = null
      },
    }
  }

  private openAside(): void {
    const { aside } = this
    if (!aside || !this.listeners.size || this.asideStream) return
    let opened = (): void => undefined
    this.streamReady = new Promise((resolve) => {
      const timer = setTimeout(resolve, STREAM_WAIT_MS)
      opened = () => {
        clearTimeout(timer)
        resolve()
      }
    })
    this.asideStream = openReconnectingStream((since) => aside.listen(since), {
      // Only main says whether Atrium is connected.
      onStatus: () => undefined,
      onEvent: (event) => {
        if (event.type === 'hello') {
          opened()
          if (this.behind || (event.data as { resync?: boolean }).resync) this.reload()
          return
        }
        const next = this.fromAside(event)
        if (next) this.tell(next)
      },
    })
  }

  private tell(event: StreamEvent): void {
    for (const l of this.listeners) l.onEvent(event)
  }

  /** The same as when the core could not say what was missed: everything loads again. */
  private reload(): void {
    this.behind = false
    this.tell({ seq: 0, type: 'hello', data: { resync: true } })
  }

  private fromMain(event: StreamEvent): StreamEvent | null {
    const { type, data } = event
    switch (type) {
      case 'account.updated': {
        const { id, network } = data as Account
        this.theirs.set(id, network)
        // It is on both now, so the chats of main take over.
        if (this.mine.delete(id)) {
          this.known.clear()
          this.reload()
        }
        return event
      }
      case 'account.removed':
        // Aside can still have it.
        if (this.theirs.delete((data as { id: string }).id)) queueMicrotask(() => this.reload())
        return event
      case 'contact.updated':
        this.meet(0, data as Contact)
        return { ...event, data: this.person((data as Contact).id) }
      case 'contact.removed':
        return this.leaves(0, event)
      case 'suggestions.updated':
        this.hints[0] = data as MergeSuggestion[]
        return { ...event, data: this.bothHints() }
    }
    return event
  }

  private leaves(side: 0 | 1, event: StreamEvent): StreamEvent | null {
    const { id } = event.data as { id: string }
    const was = this.people[side].delete(id)
    const left = this.person(id)
    if (left) return { ...event, type: 'contact.updated', data: left }
    return side && !was ? null : event
  }

  /** What aside says about its own accounts. The rest is about chats that main shows, or not for here. */
  private fromAside(event: StreamEvent): StreamEvent | null {
    const { type, data } = event
    switch (type) {
      case 'account.updated': {
        const account = { ...(data as Account), aside: true }
        if (this.theirs.has(account.id) || !this.counted) return null
        // It was connected just now: chats of it can have come in before this.
        if (!this.mine.has(account.id)) queueMicrotask(() => this.reload())
        this.mine.set(account.id, account)
        this.learn(account)
        return { ...event, data: account }
      }
      case 'account.removed':
        return this.mine.delete((data as { id: string }).id) ? event : null
      case 'chat.updated':
        return this.ownChats([data as Chat]).length ? event : null
      case 'chats.updated': {
        const chats = this.ownChats((data as { chats: Chat[] }).chats)
        return chats.length ? { ...event, data: { chats } } : null
      }
      case 'message.upserted':
        return this.ownMessages([data as Message]).length ? event : null
      case 'call.updated':
        return this.ownMessages([data as { account_id: string }]).length ? event : null
      case 'reaction.added':
        return this.mine.has((data as { message: Message }).message.account_id) ? event : null
      case 'reminder.updated':
      case 'scheduled.updated': {
        if (!this.known.has((data as Reminder).chat_id)) return null
        this.learn(data)
        return event
      }
      case 'message.removed':
      case 'typing':
      case 'receipt':
      case 'change.refused':
      case 'coder.updated':
      case 'typed.updated':
      case 'reminder.fired':
        return this.known.has((data as { chat_id: string }).chat_id) ? event : null
      case 'chat.removed':
      case 'reminder.removed':
      case 'scheduled.removed':
        return this.known.has((data as { id: string }).id) ? event : null
      case 'login.updated':
        return this.known.has((data as { login_id: string }).login_id) ? event : null
      case 'contact.updated':
        if (!this.meet(1, data as Contact)) return null
        return { ...event, data: this.person((data as Contact).id) }
      case 'contact.removed':
        return this.leaves(1, event)
      case 'suggestions.updated':
        this.hints[1] = data as MergeSuggestion[]
        return { ...event, data: this.bothHints() }
      case 'history.network':
        return this.isOwnNetwork((data as HistoryImport).network) ? event : null
      case 'status.seen':
        return event
    }
    return null
  }
}
