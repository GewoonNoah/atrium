import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  cloudKey,
  formatRecoveryKey,
  fromBase64,
  fromPassword,
  newPairKeys,
  offerChannel,
  openRecord,
  pairCommit,
  pairSession,
  proofSign,
  text,
  toBase64,
  unwrapKey,
  utf8,
  validKdf,
  verifyKeyCheck,
  type Kdf,
} from './crypto'

interface Vectors {
  [key: string]: string | string[] | Kdf
  kdf: Kdf
  to_host: string[]
  from_host: string[]
}
const file = resolve(__dirname, '../../../../../core/internal/sync/crypt/testdata/web.json')
const v = JSON.parse(readFileSync(file, 'utf8')) as Vectors
const bytes = (name: string) => fromBase64(v[name] as string)
const str = (name: string) => v[name] as string

describe('the same steps as the core', () => {
  it('proves that it has the data key', () => {
    expect(toBase64(proofSign(bytes('data_key'), bytes('salt'), 'cloud-session'))).toBe(
      str('proof'),
    )
  })

  it('makes the key of the cloud', () => {
    expect(toBase64(cloudKey(bytes('data_key')))).toBe(str('cloud_key'))
  })

  it('signs in', async () => {
    const keys = await fromPassword(str('recovery_key'), bytes('salt'), v.kdf)
    expect(toBase64(keys.auth)).toBe(str('auth'))
    const dataKey = unwrapKey(keys.wrap, bytes('wrapped'), str('user'))
    expect(toBase64(dataKey)).toBe(str('data_key'))
    expect(verifyKeyCheck(dataKey, bytes('key_check'))).toBe(true)
    expect(verifyKeyCheck(new Uint8Array(32), bytes('key_check'))).toBe(false)
  })

  it('reads the name of a computer', () => {
    const name = openRecord(bytes('data_key'), str('account'), 'relay-label', bytes('label'))
    expect(text(name)).toBe('Desk é')
    expect(() =>
      openRecord(bytes('data_key'), 'somebody else', 'relay-label', bytes('label')),
    ).toThrow()
  })

  it('opens a channel', () => {
    const offer = offerChannel(bytes('data_key'), str('host'), bytes('private'))
    expect(toBase64(offer.hello)).toBe(str('hello'))
    const channel = offer.accept(bytes('answer'))
    expect(v.to_host).toEqual(['one', 'two'].map((s) => toBase64(channel.seal(utf8(s)))))
    expect(v.from_host.map((s) => text(channel.open(fromBase64(s))))).toEqual(['three', 'four'])
    expect(() => channel.open(fromBase64(v.from_host[0] ?? ''))).toThrow()
  })

  it('refuses an answer that was changed or is for another computer', () => {
    const changed = bytes('answer')
    changed[40] = (changed[40] ?? 0) ^ 1
    const offer = offerChannel(bytes('data_key'), str('host'), bytes('private'))
    expect(() => offer.accept(changed)).toThrow()
    const other = offerChannel(bytes('data_key'), 'device-2', bytes('private'))
    expect(() => other.accept(bytes('answer'))).toThrow()
  })

  it('is approved by a computer', () => {
    const keys = newPairKeys(bytes('private'), bytes('pair_nonce'))
    expect(toBase64(pairCommit(keys))).toBe(str('pair_commit'))
    const session = pairSession(keys, bytes('pair_offer'))
    expect(session.code).toBe(str('pair_code'))
    expect(text(session.open(bytes('pair_sealed')))).toBe('payload')
  })
})

it('reads a recovery key the way people type it', () => {
  const key = str('recovery_key')
  expect(formatRecoveryKey(` ${key.toLowerCase().replaceAll('-', ' ')}\n`)).toBe(key)
  expect(formatRecoveryKey(key.replace(/^./, (c) => (c === 'A' ? 'B' : 'A')))).toBeNull()
  expect(formatRecoveryKey('')).toBeNull()
})

it('refuses password settings that are too cheap or too heavy', () => {
  expect(validKdf({ t: 3, m: 65536, p: 4 })).toBe(true)
  expect(validKdf({ t: 1, m: 65536, p: 4 })).toBe(false)
  expect(validKdf({ t: 3, m: 1024, p: 4 })).toBe(false)
  expect(validKdf({ t: 3, m: 1 << 20, p: 4 })).toBe(false)
})
