import { ApiError } from '@/api/client'
import type { SyncPasskey } from '@/api/types'
import { browserLabel, call, logOut, prove } from './account'
import {
  fromBase64,
  openForPasskey,
  proofBind,
  proofKey,
  proofSign,
  random,
  sealForPasskey,
  text,
  toBase64,
  toBase64Url,
  utf8,
  verifyKeyCheck,
  type Bytes,
} from './crypto'
import type { WebSession } from './session'

/**
 * Signing in with a passkey: Face ID, a fingerprint, Windows Hello or a security key. The passkey
 * gives this page a secret (the PRF extension of WebAuthn) that opens the data key, so nobody has to
 * type a password or approve this browser. The server gets neither the secret nor the data key
 * (core/internal/syncserver/passkeys.go).
 */
const SALT = utf8('atrium-passkey/v1')
const TIMEOUT_MS = 120_000
const prf = { eval: { first: SALT } }

/** False only when the browser cannot do it: what the passkey itself can shows when it is made. */
export async function canUsePasskeys(): Promise<boolean> {
  try {
    if (typeof PublicKeyCredential === 'undefined') return false
    // Not in every browser yet.
    const ask = (
      PublicKeyCredential as unknown as {
        getClientCapabilities?: () => Promise<Record<string, boolean | undefined>>
      }
    ).getClientCapabilities
    return !ask || (await ask.call(PublicKeyCredential))['extension:prf'] !== false
  } catch {
    return false
  }
}

const secretOf = (c: PublicKeyCredential): Bytes | null => {
  const first = c.getClientExtensionResults().prf?.results?.first
  if (!first) return null
  const bytes = ArrayBuffer.isView(first)
    ? new Uint8Array(first.buffer, first.byteOffset, first.byteLength)
    : new Uint8Array(first)
  return bytes.length === 32 ? new Uint8Array(bytes) : null
}

const nameOf = (e: unknown): string => (e instanceof Error ? e.name : '')

/** Asks the device for a passkey. Without an id the person chooses one. */
async function ask(id?: Bytes): Promise<PublicKeyCredential> {
  try {
    // The server checks a signature of the secret instead of this challenge.
    const found = await navigator.credentials.get({
      publicKey: {
        challenge: random(32),
        allowCredentials: id ? [{ type: 'public-key', id }] : [],
        userVerification: 'required',
        timeout: TIMEOUT_MS,
        extensions: { prf },
      },
    })
    if (found) return found as PublicKeyCredential
  } catch (e) {
    if (nameOf(e) !== 'NotAllowedError' && nameOf(e) !== 'AbortError') throw e
  }
  throw new Error('No passkey was used. Try again, or sign in another way.')
}

const NO_SECRET =
  'This passkey cannot open encrypted data. Update your browser or device, or sign in another way.'

interface Inside {
  /** The data key. */
  k: string
  /** The name or address of the account. */
  n: string
}

export async function withPasskey(): Promise<WebSession> {
  // First, before any call: a browser only shows its question right after a click.
  const found = await ask()
  const secret = secretOf(found)
  if (!secret) throw new Error(NO_SECRET)
  const id = toBase64Url(new Uint8Array(found.rawId))
  const { challenge } = await call<{ challenge: string }>('POST', '/v1/passkey/challenge')
  const sig = toBase64(proofSign(secret, fromBase64(challenge), 'passkey-login'))
  const out = await call<{
    token: string
    device_id: string
    user_id: string
    key_check: string
    sealed: string
  }>('POST', '/v1/passkey/login', { body: { id, challenge, sig } })
  try {
    const inside = JSON.parse(
      text(openForPasskey(secret, id, fromBase64(out.sealed))),
    ) as Partial<Inside>
    const dataKey = fromBase64(inside.k ?? '')
    if (dataKey.length === 32 && verifyKeyCheck(dataKey, fromBase64(out.key_check)))
      return {
        token: out.token,
        deviceId: out.device_id,
        userId: out.user_id,
        name: inside.n ?? '',
        dataKey,
      }
  } catch {
    // Said below.
  }
  void logOut(out.token)
  throw new Error('The key of this account could not be opened. Try again.')
}

export async function addPasskey(s: WebSession): Promise<void> {
  let made: PublicKeyCredential
  try {
    made = (await navigator.credentials.create({
      publicKey: {
        challenge: random(32),
        rp: { name: 'Atrium' },
        // The same id each time, so that a device keeps one passkey for an account.
        user: { id: utf8(s.userId), name: s.name, displayName: s.name },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: {
          residentKey: 'required',
          requireResidentKey: true,
          userVerification: 'required',
        },
        timeout: TIMEOUT_MS,
        extensions: { prf },
      },
    })) as PublicKeyCredential
  } catch (e) {
    if (nameOf(e) === 'NotAllowedError' || nameOf(e) === 'AbortError')
      throw new Error('No passkey was made. Try again, or skip this.', { cause: e })
    throw new Error('Your device could not make a passkey.', { cause: e })
  }
  // Some devices only give the secret when the passkey is used.
  const secret = secretOf(made) ?? secretOf(await ask(new Uint8Array(made.rawId)))
  if (!secret) throw new Error(NO_SECRET)
  const id = toBase64Url(new Uint8Array(made.rawId))
  const inside: Inside = { k: toBase64(s.dataKey), n: s.name }
  const key = proofKey(secret)
  const sealed = sealForPasskey(secret, id, utf8(JSON.stringify(inside)))
  await call('POST', '/v1/passkeys', {
    token: s.token,
    body: {
      id,
      label: browserLabel(),
      public_key: toBase64(key),
      sealed: toBase64(sealed),
      proof: await prove(s, 'passkey-add', proofBind(utf8(id), key, sealed)),
    },
  })
}

/** Whether the server still takes a new passkey: only shortly after signing in. */
export const mayAddPasskey = async (s: WebSession): Promise<boolean> =>
  (await canUsePasskeys()) &&
  !!(await call<{ fresh?: boolean }>('GET', '/v1/account', { token: s.token })).fresh

export const passkeys = (s: WebSession): Promise<SyncPasskey[]> =>
  call<SyncPasskey[]>('GET', '/v1/passkeys', { token: s.token }).catch((e: unknown) => {
    if (e instanceof ApiError && e.status === 404) return []
    throw e
  })

export const removePasskey = async (s: WebSession, id: string): Promise<void> =>
  call('DELETE', `/v1/passkeys/${encodeURIComponent(id)}`, {
    token: s.token,
    body: { proof: await prove(s, 'passkey-remove', proofBind(utf8(id))) },
  })
