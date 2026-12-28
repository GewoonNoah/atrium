import { ApiError } from '@/api/client'
import type { SyncCloud, SyncCodeSent, SyncPairStatus, SyncTwoStep } from '@/api/types'
import {
  cloudKey,
  equal,
  formatRecoveryKey,
  fromBase64,
  fromPassword,
  newPairKeys,
  normalizeUser,
  openRecord,
  pairCommit,
  pairSession,
  proofSign,
  random,
  text,
  toBase64,
  toBase64Url,
  unwrapKey,
  utf8,
  validKdf,
  verifyKeyCheck,
  type Kdf,
  type PairKeys,
  type PairSession,
} from './crypto'
import type { WebSession } from './session'
import { sha256 } from '@noble/hashes/sha2.js'

/**
 * Signing in from a browser, against the sync server this page came from. The same protocol as
 * core/internal/sync: the server never sees the recovery key, the password or the data key.
 */

interface CallOptions {
  body?: unknown
  token?: string
  headers?: Record<string, string>
}

async function readJson(url: string, init: RequestInit): Promise<{ res: Response; data: unknown }> {
  const res = await fetch(url, { ...init, cache: 'no-store', credentials: 'omit' })
  const data: unknown = await res.json().catch(() => null)
  return { res, data }
}

/** One call to the sync server. Errors get the codes that the settings screens know. */
export async function call<T>(method: string, path: string, o: CallOptions = {}): Promise<T> {
  const headers: Record<string, string> = { ...o.headers }
  if (o.token) headers.Authorization = `Bearer ${o.token}`
  if (o.body !== undefined) headers['Content-Type'] = 'application/json'
  let answer
  try {
    answer = await readJson(path, { method, headers, body: JSON.stringify(o.body) })
  } catch {
    throw new ApiError(503, 'offline', 'Cannot reach the sync server')
  }
  const { res, data } = answer
  if (res.ok) return data as T
  const e = (data ?? {}) as { code?: string; message?: string }
  throw new ApiError(
    res.status,
    `sync_${e.code ?? 'failed'}`,
    e.message ?? `The server answered ${res.status}`,
  )
}

export interface AuthInfo {
  method: 'password' | 'infaris'
  url?: string
  key?: string
  passwords?: boolean
  /** The service that runs an Atrium for an account (docs/cloud.md). */
  cloud?: string
  /** The page has a new address, and browsers move there (move.ts). */
  moved?: { from: string; to: string }
}

export const authInfo = (): Promise<AuthInfo> => call('GET', '/v1/auth')

/** The session is over: signed out elsewhere, or from before the key of the account changed. */
export const isSignedOut = (e: unknown): boolean =>
  e instanceof ApiError && (e.status === 401 || e.code === 'sync_epoch_stale')

// --- the code by email (Infaris Auth) -----------------------------------------------------

interface Challenge {
  algorithm: string
  challenge: string
  maxnumber: number
  salt: string
  signature: string
}

const refused = (code: string, message: string): ApiError => new ApiError(422, code, message)

/** The work that keeps bots from sending mail: the number whose hash is the one asked for. */
export async function solve(c: Challenge): Promise<string> {
  if (c.algorithm === 'SHA-256' && c.maxnumber <= 5_000_000) {
    for (let n = 0; n <= c.maxnumber; n += 1) {
      if (n % 5000 === 0) await new Promise((r) => setTimeout(r)) // lets the page draw
      const hash = sha256(utf8(c.salt + n))
      if (hash.reduce((s, b) => s + b.toString(16).padStart(2, '0'), '') !== c.challenge) continue
      const { algorithm, challenge, salt, signature } = c
      return btoa(JSON.stringify({ algorithm, challenge, number: n, salt, signature }))
    }
  }
  throw refused('auth_refused', 'The sign-in service asked for something this page does not know.')
}

class EmailSignIn {
  private verifier = toBase64Url(random(32))
  private constructor(
    private info: AuthInfo,
    readonly email: string,
  ) {}

  private async auth<T>(method: string, path: string, body?: unknown, token?: string): Promise<T> {
    let answer
    try {
      answer = await readJson((this.info.url ?? '') + path, {
        method,
        headers: {
          apikey: this.info.key ?? '',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      })
    } catch {
      throw refused('auth_unavailable', 'Cannot reach the sign-in service. Try again in a moment.')
    }
    const { res, data } = answer
    if (res.ok) return data as T
    if (res.status === 429) throw refused('sync_rate_limited', '')
    if (path === '/verify')
      throw refused(
        'wrong_email_code',
        'That code is not right, or it is too old. Check it, or ask for a new one.',
      )
    throw refused(
      'auth_refused',
      'The sign-in service did not accept this. Try again, or ask the owner of the server.',
    )
  }

  static async start(email: string): Promise<{ signIn: EmailSignIn; sent: SyncCodeSent }> {
    const address = email.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+$/.test(address))
      throw refused('bad_email', 'That does not look like an email address')
    const s = new EmailSignIn(await authInfo(), address)
    const settings = await s.auth<{ botProtection?: boolean }>('GET', '/settings')
    const altcha = settings.botProtection
      ? await solve(await s.auth<Challenge>('GET', '/challenge'))
      : undefined
    const out = await s.auth<{ code_length: number; expires_in: number }>('POST', '/otp', {
      email: address,
      language: document.documentElement.lang === 'nl' ? 'nl' : 'en',
      flow_challenge_method: 'S256',
      flow_challenge: toBase64Url(sha256(utf8(s.verifier))),
      altcha,
    })
    return { signIn: s, sent: { email: address, ...out } }
  }

  async verify(code: string): Promise<{ token: string; user: string; exists: boolean }> {
    const out = await this.auth<{ access_token?: string; mfa_required?: boolean }>(
      'POST',
      '/verify',
      { email: this.email, code, flow_verifier: this.verifier, type: 'email' },
    )
    if (!out.access_token)
      throw refused(
        'second_step',
        'This account asks for a second step, which Atrium cannot do yet.',
      )
    const who = await call<{ user: string; exists: boolean }>('POST', '/v1/identity', {
      headers: { 'X-Atrium-Identity': out.access_token },
    })
    return { ...who, token: out.access_token }
  }

  /** The token was only needed to get in. */
  end(token: string): void {
    void this.auth('POST', '/logout?scope=local', undefined, token).catch(() => undefined)
  }
}

// --- unlocking the account ------------------------------------------------------------------

interface LoginAnswer {
  token: string
  device_id: string
  user_id: string
  salt: string
  kdf: Kdf
  wrapped_key: string
  key_check: string
}

export async function logIn(
  user: string,
  password: string,
  name: string,
  headers: Record<string, string> = {},
  code?: string,
): Promise<WebSession> {
  const account = normalizeUser(user)
  const pre = await call<{ salt: string; kdf: Kdf }>('POST', '/v1/prelogin', {
    body: { user: account },
    headers,
  })
  if (!validKdf(pre.kdf))
    throw new Error(
      'The server asked for password settings that are too weak or too heavy. Nothing was sent.',
    )
  const keys = await fromPassword(password, fromBase64(pre.salt), pre.kdf)
  const out = await call<LoginAnswer>('POST', '/v1/login', {
    body: { user: account, auth_key: toBase64(keys.auth), code },
    headers,
  })
  const same =
    equal(fromBase64(out.salt), fromBase64(pre.salt)) &&
    out.kdf.t === pre.kdf.t &&
    out.kdf.m === pre.kdf.m &&
    out.kdf.p === pre.kdf.p
  if (!same)
    throw new Error(
      'The server gave different password settings than it announced. Nothing was changed.',
    )
  try {
    const dataKey = unwrapKey(keys.wrap, fromBase64(out.wrapped_key), account)
    if (verifyKeyCheck(dataKey, fromBase64(out.key_check)))
      return { token: out.token, deviceId: out.device_id, userId: out.user_id, name, dataKey }
  } catch {
    // Said below.
  }
  void logOut(out.token)
  throw new Error('The key of this account could not be opened. Try again.')
}

/** Ends a session on the server. False when the server could not be told, so the session goes on. */
export const logOut = (token: string): Promise<boolean> =>
  call<void>('POST', '/v1/logout', { token }).then(
    () => true,
    // A session that had ended already needs nothing more.
    (e: unknown) => isSignedOut(e),
  )

/** What this browser is called where it asks to be let in. The server sees it too. */
export function browserLabel(): string {
  const p = navigator.platform.toLowerCase()
  if (p.includes('win')) return 'Browser on Windows'
  if (/iphone|ipad/.test(p)) return 'Browser on iPhone or iPad'
  if (p.includes('mac')) return 'Browser on a Mac'
  if (p.includes('linux')) return 'Browser on Linux or Android'
  return 'Browser'
}

interface PairState {
  state: string
  offer_key?: string
  sealed?: string
}

interface Pairing {
  id: string
  secret: string
  keys: PairKeys
  session?: PairSession
  /** The sign-in that came in, while the person did not confirm it yet. */
  ready?: WebSession
}

/** Everything on the way in. Lives until there is a session. */
export class SignIn {
  private email: EmailSignIn | null = null
  private who: { token: string; user: string } | null = null
  private pairing: Pairing | null = null

  constructor(private done: (session: WebSession) => void) {}

  async sendCode(address: string): Promise<SyncCodeSent> {
    const { signIn, sent } = await EmailSignIn.start(address)
    this.email = signIn
    this.who = null
    return sent
  }

  async verify(code: string): Promise<void> {
    if (!this.email) throw new ApiError(422, 'sync_identity_needed', '')
    const who = await this.email.verify(code.trim())
    if (!who.exists) {
      this.email.end(who.token)
      throw new Error(
        'There is no Atrium account for this address yet. Make one in the Atrium app on your computer first.',
      )
    }
    this.who = who
  }

  private identity(): { user: string; headers: Record<string, string>; name: string } {
    if (!this.who || !this.email) throw new ApiError(422, 'sync_identity_needed', '')
    return {
      user: this.who.user,
      headers: { 'X-Atrium-Identity': this.who.token },
      name: this.email.email,
    }
  }

  private finish(session: WebSession): void {
    if (this.who) this.email?.end(this.who.token)
    this.email = this.who = this.pairing = null
    this.done(session)
  }

  async withRecoveryKey(typed: string, code?: string): Promise<void> {
    const key = formatRecoveryKey(typed)
    if (!key) throw new Error('That recovery key has a typo. Check it against the one you saved.')
    const { user, headers, name } = this.identity()
    try {
      this.finish(await logIn(user, key, name, headers, code))
    } catch (e) {
      if (e instanceof ApiError && e.code === 'sync_unauthorized')
        throw refused('wrong_key', 'That is not the current recovery key of this account')
      throw e
    }
  }

  async withPassword(user: string, password: string, code?: string): Promise<void> {
    this.finish(await logIn(user, password, user.trim(), {}, code))
  }

  async askComputer(): Promise<void> {
    const { user, headers } = this.identity()
    const keys = newPairKeys()
    const { id, secret } = await call<{ id: string; secret: string }>('POST', '/v1/pair/start', {
      body: { user, label: browserLabel(), commit: toBase64(pairCommit(keys)) },
      headers,
    })
    this.pairing = { id, secret, keys }
  }

  async pairStatus(): Promise<SyncPairStatus> {
    const p = this.pairing
    if (!p) return { state: 'denied' }
    if (p.ready) return { state: 'confirm', code: p.session?.code }
    const path = `/v1/pair/${encodeURIComponent(p.id)}`
    const headers = { 'X-Pair-Secret': p.secret }
    let st: PairState
    try {
      st = await call<PairState>('GET', path, { headers })
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return { state: 'denied' }
      throw e
    }
    if (st.state === 'waiting') return { state: 'waiting' }
    if (['offered', 'revealed', 'minted'].includes(st.state)) {
      p.session ??= pairSession(p.keys, fromBase64(st.offer_key ?? ''))
      if (st.state === 'offered') {
        // Only now, after the computer has shown its key, ours is shown. When the answer to this
        // got lost the state tells, and it is not sent again.
        await call('POST', `${path}/reveal`, {
          headers,
          body: { public_key: toBase64(p.keys.pub), nonce: toBase64(p.keys.nonce) },
        })
      }
      return { state: 'compare', code: p.session.code }
    }
    if (st.state !== 'approved' || !p.session) return { state: 'denied' }
    const payload = JSON.parse(text(p.session.open(fromBase64(st.sealed ?? '')))) as Record<
      'k' | 't' | 'd' | 'u',
      string
    >
    const dataKey = fromBase64(payload.k)
    const info = await call<{ user_id: string; key_check: string }>('GET', '/v1/account', {
      token: payload.t,
    })
    if (info.user_id !== payload.u || !verifyKeyCheck(dataKey, fromBase64(info.key_check)))
      throw new Error('The key from the other computer did not match this account')
    p.ready = {
      token: payload.t,
      deviceId: payload.d,
      userId: payload.u,
      name: this.identity().name,
      dataKey,
    }
    return { state: 'confirm', code: p.session.code }
  }

  /**
   * The code shows the other computer that it talks to this browser, but nothing shows this browser
   * that the answer came from that computer: a server that lies could have made it, with a key of its
   * own. So nothing is kept before the person says that the other computer took the code.
   */
  async pairConfirm(yes: boolean): Promise<void> {
    const ready = this.pairing?.ready
    if (!ready) throw new Error('There is no approval to confirm. Ask the other computer again')
    if (yes) return this.finish(ready)
    this.pairing = null
    await call('POST', '/v1/logout', { token: ready.token }).catch(() => undefined)
  }
}

// --- Atrium in the cloud ----------------------------------------------------------------------

type CloudAnswer = Omit<SyncCloud, 'available'>

async function callCloud(
  url: string,
  method: string,
  token: string,
  body?: unknown,
  action = '',
): Promise<SyncCloud> {
  try {
    const answer = await call<CloudAnswer>(method, `${url}/v1/cloud${action}`, { token, body })
    return { available: true, ...answer }
  } catch (e) {
    if (e instanceof ApiError && e.code === 'offline')
      throw new Error('Atrium in the cloud cannot be reached right now. Try again in a moment.', {
        cause: e,
      })
    throw e
  }
}

/** Whether signing in takes a code too. A server from before that does not know the question. */
export const twoStep = (s: WebSession): Promise<SyncTwoStep> =>
  call<Omit<SyncTwoStep, 'available'>>('GET', '/v1/two-step', { token: s.token }).then((t) => ({
    available: true,
    ...t,
  }))

export async function cloudStatus(s: WebSession): Promise<SyncCloud> {
  const { cloud } = await authInfo()
  return cloud ? callCloud(cloud, 'GET', s.token) : { available: false, state: 'off' }
}

async function cloudAddress(): Promise<string> {
  const { cloud } = await authInfo()
  if (!cloud) throw new Error('This sync server does not offer Atrium in the cloud')
  return cloud
}

/** Shows that this browser has the data key, without sending it. */
export async function prove(
  s: WebSession,
  action: string,
  bind?: Uint8Array,
): Promise<{ challenge: string; sig: string }> {
  const ch = await call<{ id: string; challenge: string }>('POST', '/v1/challenge', {
    token: s.token,
  })
  const sig = toBase64(proofSign(s.dataKey, fromBase64(ch.challenge), action, bind))
  return { challenge: ch.id, sig }
}

const cloudProof = (s: WebSession): ReturnType<typeof prove> => prove(s, 'cloud-session')

/**
 * On gives the service a session of its own and the data key. Off removes the chats there; it gets
 * a proof and the key of what it keeps, with which it can sign out of the networks.
 */
export async function setCloud(s: WebSession, on: boolean): Promise<SyncCloud> {
  const cloud = await cloudAddress()
  const proof = await cloudProof(s)
  if (!on) return callCloud(cloud, 'DELETE', s.token, { proof, key: toBase64(cloudKey(s.dataKey)) })
  const made = await call<{ token: string; device_id: string }>('POST', '/v1/cloud/session', {
    token: s.token,
    body: { proof },
  })
  try {
    return await callCloud(cloud, 'PUT', made.token, {
      data_key: toBase64(s.dataKey),
      device_id: made.device_id,
      user: s.name,
    })
  } catch (e) {
    void logOut(made.token) // nobody uses it
    throw e
  }
}

/** Makes the service forget the key of what it keeps. Nothing comes in until it is unlocked. */
export async function lockCloud(s: WebSession): Promise<SyncCloud> {
  const cloud = await cloudAddress()
  await callCloud(cloud, 'POST', s.token, { proof: await cloudProof(s) }, '/lock')
  return callCloud(cloud, 'GET', s.token)
}

/** `asked` says that the person did it, which also ends a lock of their own. */
export async function unlockCloud(s: WebSession, asked: boolean): Promise<SyncCloud> {
  const cloud = await cloudAddress()
  const key = toBase64(cloudKey(s.dataKey))
  await callCloud(cloud, 'POST', s.token, { key, asked }, '/unlock')
  return callCloud(cloud, 'GET', s.token)
}

/** Looks how the cloud is, and gives the key back when the service started again. */
export async function keepCloud(s: WebSession): Promise<SyncCloud> {
  const c = await cloudStatus(s)
  if (c.state !== 'locked' || c.paused) return c
  return unlockCloud(s, false).catch(() => c) // the person can try, and then hears why
}

export interface Computer {
  id: string
  name: string
  /** A server that is always on, where networks can be connected from here (docs/always-on.md). */
  alwaysOn: boolean
}

/** What the sealed label of a computer says: a name, or JSON when there is more to say. */
export function readLabel(label: string): Pick<Computer, 'name' | 'alwaysOn'> {
  if (label.startsWith('{')) {
    try {
      const more = JSON.parse(label) as { name?: unknown; always_on?: unknown }
      if (typeof more.name === 'string')
        return { name: more.name, alwaysOn: more.always_on === true }
    } catch {
      // a computer that has a strange name
    }
  }
  return { name: label, alwaysOn: false }
}

/** The computers of the account that take browsers right now, those that are always on first. */
export async function computers(s: WebSession): Promise<Computer[]> {
  const list = await call<{ id: string; label: string }[]>('GET', '/v1/relay/hosts', {
    token: s.token,
  })
  return list
    .flatMap(({ id, label }) => {
      try {
        const sealed = openRecord(s.dataKey, s.userId, 'relay-label', fromBase64(label))
        return [{ id, ...readLabel(text(sealed)) }]
      } catch {
        return [] // not one of ours, or from before the key changed
      }
    })
    .sort(
      (a, b) =>
        Number(b.alwaysOn) - Number(a.alwaysOn) ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id),
    )
}
