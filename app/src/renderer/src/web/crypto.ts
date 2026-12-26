import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { ed25519, x25519 } from '@noble/curves/ed25519.js'
import { argon2idAsync } from '@noble/hashes/argon2.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'

/**
 * The browser's side of core/internal/sync/crypt: the same steps, from the same well known
 * parts. Both are held against core/internal/sync/crypt/testdata/web.json.
 */

export type Bytes = Uint8Array<ArrayBuffer>

const encoder = new TextEncoder()
export const utf8 = (text: string): Bytes => encoder.encode(text)
export const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

export function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

export const random = (n: number): Bytes => crypto.getRandomValues(new Uint8Array(n))

export function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

/** A plain loop: the kept list is hundreds of kB, and Uint8Array.from takes 25 times as long. */
export function fromBase64(s: string): Bytes {
  const raw = atob(s)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i)
  return out
}

export const toBase64Url = (bytes: Uint8Array): string =>
  toBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')

export function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  a.forEach((v, i) => (diff |= v ^ (b[i] ?? 0)))
  return diff === 0
}

const derive = (secret: Uint8Array, info: string): Uint8Array =>
  hkdf(sha256, secret, undefined, utf8(`atrium-sync/v1/${info}`), 32)

const NONCE = 24
const damaged = (): Error => new Error('Could not decrypt this')

function open(key: Uint8Array, blob: Uint8Array, aad: string): Bytes {
  if (blob.length < NONCE + 16) throw damaged()
  try {
    return new Uint8Array(
      xchacha20poly1305(key, blob.subarray(0, NONCE), utf8(aad)).decrypt(blob.subarray(NONCE)),
    )
  } catch {
    throw damaged()
  }
}

function seal(key: Uint8Array, plain: Uint8Array, aad: string): Bytes {
  const nonce = random(NONCE)
  return concat(nonce, xchacha20poly1305(key, nonce, utf8(aad)).encrypt(plain))
}

/** What this browser keeps of the chats of one computer (copy.ts). */
export const sealCopy = (dataKey: Uint8Array, host: string, plain: Uint8Array): Bytes =>
  seal(derive(dataKey, 'browser-copy'), plain, `browser-copy|${host}`)
export const openCopy = (dataKey: Uint8Array, host: string, blob: Uint8Array): Bytes =>
  open(derive(dataKey, 'browser-copy'), blob, `browser-copy|${host}`)

/** What a proof covers of a request: every part with its length in front, as proto/bind.go does. */
export const proofBind = (...parts: Uint8Array[]): Bytes =>
  concat(
    ...parts.flatMap((p) => {
      const size = new Uint8Array(4)
      new DataView(size.buffer).setUint32(0, p.length)
      return [size, p]
    }),
  )

/** Shows the server that this browser has the data key: a signature over its challenge, for one action. */
export function proofSign(
  dataKey: Uint8Array,
  challenge: Uint8Array,
  action: string,
  bind: Uint8Array = new Uint8Array(0),
): Bytes {
  const message = concat(utf8(`atrium-proof|${action}|`), challenge, utf8('|'), sha256(bind))
  return new Uint8Array(ed25519.sign(message, derive(dataKey, 'proof-ed25519')))
}

/** The key with which the server checks what `proofSign` made. */
export const proofKey = (secret: Uint8Array): Bytes =>
  new Uint8Array(ed25519.getPublicKey(derive(secret, 'proof-ed25519')))

/** What the server keeps for a passkey, which only the secret of that passkey opens. */
export const sealForPasskey = (secret: Uint8Array, id: string, plain: Uint8Array): Bytes =>
  seal(derive(secret, 'passkey-seal'), plain, `passkey|${id}`)
export const openForPasskey = (secret: Uint8Array, id: string, blob: Uint8Array): Bytes =>
  open(derive(secret, 'passkey-seal'), blob, `passkey|${id}`)

/** For the other address of this page (move.ts): only the tab that made `pub` can open it. */
const moveKey = (shared: Uint8Array, once: Uint8Array, pub: Uint8Array): Uint8Array =>
  derive(concat(shared, once, pub), 'browser-move')
export function sealMove(pub: Uint8Array, id: string, plain: Uint8Array): Bytes {
  const priv = random(32)
  const once = x25519.getPublicKey(priv)
  const key = moveKey(x25519.getSharedSecret(priv, pub), once, pub)
  return concat(once, seal(key, plain, `browser-move|${id}`))
}
export function openMove(priv: Uint8Array, id: string, blob: Uint8Array): Bytes {
  const once = blob.subarray(0, 32)
  const key = moveKey(x25519.getSharedSecret(priv, once), once, x25519.getPublicKey(priv))
  return open(key, blob.subarray(32), `browser-move|${id}`)
}

/** Opens what the Atrium in the cloud keeps, and nothing else of the account. */
export const cloudKey = (dataKey: Uint8Array): Uint8Array => derive(dataKey, 'cloud-vault')

// --- signing in ---------------------------------------------------------------------------

export interface Kdf {
  t: number
  m: number
  p: number
}

/** The same floor and ceiling as the core: a server may not ask for a cheap derivation. */
export const validKdf = (k: Kdf): boolean =>
  k.t >= 3 && k.t <= 8 && k.m >= 64 * 1024 && k.m <= 256 * 1024 && k.p >= 1 && k.p <= 16

export const normalizeUser = (name: string): string => name.normalize('NFKC').trim().toLowerCase()

/** The two keys a password gives. Only `auth` leaves the browser. */
export async function fromPassword(
  password: string,
  salt: Uint8Array,
  k: Kdf,
): Promise<{ auth: Uint8Array; wrap: Uint8Array }> {
  const master = await argon2idAsync(utf8(password.normalize('NFKC')), salt, {
    t: k.t,
    m: k.m,
    p: k.p,
    dkLen: 32,
  })
  return { auth: derive(master, 'auth'), wrap: derive(master, 'wrap') }
}

export const unwrapKey = (wrap: Uint8Array, blob: Uint8Array, user: string): Bytes =>
  open(wrap, blob, `wrap|${normalizeUser(user)}`)

export function verifyKeyCheck(dataKey: Uint8Array, check: Uint8Array): boolean {
  try {
    return text(open(derive(dataKey, 'check'), check, 'check')) === 'atrium'
  } catch {
    return false
  }
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

function base32(bytes: Uint8Array): string {
  let out = ''
  let bits = 0
  let value = 0
  for (const b of bytes) {
    value = (value << 8) | b
    bits += 8
    while (bits >= 5) {
      bits -= 5
      out += ALPHABET[(value >> bits) & 31]
    }
    value &= (1 << bits) - 1
  }
  return bits > 0 ? out + ALPHABET[(value << (5 - bits)) & 31] : out
}

/** The recovery key as it was shown, whatever way it was typed. Null when it has a typo. */
export function formatRecoveryKey(typed: string): string | null {
  const all = typed.toUpperCase().replace(/[\s-]/g, '')
  if (all.length !== 56 || [...all].some((c) => !ALPHABET.includes(c))) return null
  const sum = base32(sha256(utf8(`atrium-recovery|${all.slice(0, 52)}`)).subarray(0, 3)).slice(0, 4)
  return sum === all.slice(52) ? (all.match(/.{4}/g) ?? []).join('-') : null
}

// --- records ------------------------------------------------------------------------------

export function openRecord(
  dataKey: Uint8Array,
  account: string,
  id: string,
  blob: Uint8Array,
): Bytes {
  if (blob[0] !== 1) throw damaged()
  const padded = open(
    derive(dataKey, 'record-seal'),
    blob.subarray(1),
    `atrium-sync/v1|${account}|${id}`,
  )
  const size = padded.length < 4 ? Infinity : new DataView(padded.buffer).getUint32(0)
  if (size > padded.length - 4) throw damaged()
  return padded.slice(4, 4 + size)
}

// --- approval by another computer -----------------------------------------------------------

export interface PairKeys {
  priv: Uint8Array
  pub: Uint8Array
  nonce: Uint8Array
}

export function newPairKeys(priv = random(32), nonce = random(16)): PairKeys {
  return { priv, pub: x25519.getPublicKey(priv), nonce }
}

export const pairCommit = (k: PairKeys): Uint8Array =>
  sha256(concat(utf8('atrium-pair-commit|'), k.pub, k.nonce))

export interface PairSession {
  /** The number that is on both screens. */
  code: string
  open: (sealed: Uint8Array) => Bytes
}

export function pairSession(k: PairKeys, pubOld: Uint8Array): PairSession {
  const shared = x25519.getSharedSecret(k.priv, pubOld)
  const root = derive(concat(shared, k.pub, pubOld, k.nonce), 'pair')
  const code = new DataView(new Uint8Array(derive(root, 'pair-code')).buffer).getUint32(0) % 1e6
  const digits = String(code).padStart(6, '0')
  const key = derive(root, 'pair-seal')
  return {
    code: `${digits.slice(0, 3)} ${digits.slice(3)}`,
    open: (sealed) => open(key, sealed, 'pair'),
  }
}

// --- the channel to a computer ----------------------------------------------------------------

export interface Channel {
  seal: (plain: Uint8Array) => Bytes
  /** Throws when a message was changed, repeated or left out; the channel is of no use then. */
  open: (sealed: Uint8Array) => Bytes
}

function counter(): () => Uint8Array {
  let n = 0n
  return () => {
    const nonce = new Uint8Array(NONCE)
    new DataView(nonce.buffer).setBigUint64(NONCE - 8, n++)
    return nonce
  }
}

/** Starts a channel to the computer with the id `host`. See crypt/channel.go for the steps. */
export function offerChannel(
  dataKey: Uint8Array,
  host: string,
  priv = random(32),
): { hello: Bytes; accept: (answer: Uint8Array) => Channel } {
  const psk = derive(dataKey, 'relay')
  const pub = x25519.getPublicKey(priv)
  const mac = (side: string, ...keys: Uint8Array[]): Uint8Array =>
    hmac(sha256, psk, concat(utf8(`atrium-relay|${side}|${host}|`), ...keys))
  return {
    hello: concat(pub, mac('client', pub)),
    accept(answer) {
      const pubHost = answer.slice(0, 32)
      if (answer.length !== 64 || !equal(answer.subarray(32), mac('host', pub, pubHost)))
        throw damaged()
      const shared = x25519.getSharedSecret(priv, pubHost)
      const root = derive(concat(shared, psk, sha256(utf8(host)), pub, pubHost), 'relay-root')
      const toHost = derive(root, 'relay-to-host')
      const toClient = derive(root, 'relay-to-client')
      const [out, into] = [counter(), counter()]
      return {
        seal: (plain) => new Uint8Array(xchacha20poly1305(toHost, out()).encrypt(plain)),
        open(sealed) {
          try {
            return new Uint8Array(xchacha20poly1305(toClient, into()).decrypt(sealed))
          } catch {
            throw damaged()
          }
        },
      }
    },
  }
}
