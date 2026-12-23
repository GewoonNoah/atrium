import { describe, expect, it } from 'vitest'
import {
  bareCoreMediaUrl,
  githubRepo,
  isCoreMailFileUrl,
  isCoreMediaUrl,
  isGiphyId,
  isGiphyMediaUrl,
  isLocalHost,
  isTrustedPage,
  parseAiBase,
} from './urls'

const HASH = 'a'.repeat(64)
const CORE = 'http://127.0.0.1:51234'

describe('parseAiBase', () => {
  it('accepts https and strips the trailing slash', () => {
    expect(parseAiBase('https://api.openai.com/v1/')).toEqual({
      base: 'https://api.openai.com/v1',
      local: false,
    })
  })
  it('accepts http only for this computer and private networks', () => {
    expect(parseAiBase('http://localhost:11434/v1')).toEqual({
      base: 'http://localhost:11434/v1',
      local: true,
    })
    expect(parseAiBase('http://192.168.1.20:8080/v1')).toMatchObject({ local: true })
    expect(parseAiBase('http://[::1]:8080')).toMatchObject({ local: true })
    expect(parseAiBase('http://example.com/v1')).toHaveProperty('error')
    expect(parseAiBase('http://8.8.8.8/v1')).toHaveProperty('error')
  })
  it('refuses other schemes, credentials, queries and empty values', () => {
    for (const bad of ['', '  ', 'ftp://x.com', 'file:///etc', 'javascript:1', 'not a url', 42]) {
      expect(parseAiBase(bad)).toHaveProperty('error')
    }
    expect(parseAiBase('https://user:pw@x.com/v1')).toHaveProperty('error')
    expect(parseAiBase('https://x.com/v1?key=1')).toHaveProperty('error')
  })
})

describe('isLocalHost', () => {
  it('knows private ranges', () => {
    for (const host of [
      'localhost',
      'a.localhost',
      'nas.local',
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.9.9',
      '192.168.0.5',
      'fd12::1',
      'fe80::1',
      '::ffff:127.0.0.1',
    ]) {
      expect(isLocalHost(host), host).toBe(true)
    }
    for (const host of [
      'example.com',
      '172.32.0.1',
      '172.15.0.1',
      '11.0.0.1',
      '8.8.8.8',
      '2001:db8::1',
      'localhost.example.com',
    ]) {
      expect(isLocalHost(host), host).toBe(false)
    }
  })
})

describe('isCoreMediaUrl', () => {
  it('accepts a media hash on the core origin, with or without a token', () => {
    expect(isCoreMediaUrl(`${CORE}/v1/media/${HASH}`, CORE)).toBe(true)
    expect(isCoreMediaUrl(`${CORE}/v1/media/${HASH}?token=abc`, CORE)).toBe(true)
  })
  it('refuses other origins, paths and shapes', () => {
    const bad = [
      `http://127.0.0.1:9999/v1/media/${HASH}`,
      `http://localhost:51234/v1/media/${HASH}`,
      `https://127.0.0.1:51234/v1/media/${HASH}`,
      `http://evil.com@127.0.0.1:51234/v1/media/${HASH}`,
      `${CORE}/v1/media/${HASH}/extra`,
      `${CORE}/v1/media/../chats`,
      `${CORE}/v1/media/${HASH.slice(1)}`,
      `${CORE}/v1/chats`,
      `${CORE}/v1/media/${'G'.repeat(64)}`,
      'file:///c:/secret',
      'nonsense',
      undefined,
      12,
    ]
    for (const url of bad) expect(isCoreMediaUrl(url, CORE), String(url)).toBe(false)
  })
  it('drops the token query', () => {
    expect(bareCoreMediaUrl(`${CORE}/v1/media/${HASH}?token=abc#x`)).toBe(
      `${CORE}/v1/media/${HASH}`,
    )
  })
})

describe('isCoreMailFileUrl', () => {
  const file = `${CORE}/v1/mail/messages/e1f2-a/files/2`
  it('accepts a file of a mail on the core origin', () => {
    for (const url of [file, `${file}.1.3`, `${file}?token=abc`]) {
      expect(isCoreMailFileUrl(url, CORE), url).toBe(true)
    }
    expect(bareCoreMediaUrl(`${file}?token=abc`)).toBe(file)
  })
  it('refuses other origins, routes and shapes', () => {
    const bad = [
      file.replace('51234', '9999'),
      file.replace('127.0.0.1', 'localhost'),
      file.replace('http:', 'https:'),
      file.replace('127.0.0.1', 'evil.com@127.0.0.1'),
      file.replace(CORE, 'https://evil.com'),
      file.replace(CORE, `https://evil.com/?${CORE}`),
      `${CORE}/v1/mail/messages/e1/frame`,
      `${CORE}/v1/mail/messages/e1`,
      `${CORE}/v1/mail/messages/e1/files/`,
      `${CORE}/v1/mail/messages/e1/files/2/extra`,
      `${CORE}/v1/mail/messages/e1/files/a`,
      `${CORE}/v1/mail/messages/e1/files/2.`,
      `${CORE}/v1/mail/messages/e1/files/../../../mailboxes`,
      `${CORE}/v1/mail/messages/..%2f..%2fchats/files/2`,
      `${CORE}/v1/mail/messages/e%31/files/2`,
      `${CORE}/v1/mail/messages/${'e'.repeat(101)}/files/2`,
      `${CORE}/v1/agent/mail/messages/e1/files/2`,
      `${CORE}/v1/media/${HASH}`,
      'file:///etc/passwd',
      '',
      null,
      {},
    ]
    for (const url of bad) expect(isCoreMailFileUrl(url, CORE), String(url)).toBe(false)
    // And a file of a mail is no media of a chat: saving and T3 Code only take that.
    expect(isCoreMediaUrl(file, CORE)).toBe(false)
  })
})

describe('giphy', () => {
  it('only trusts giphy media hosts over https', () => {
    expect(isGiphyMediaUrl('https://media2.giphy.com/media/x/200w.gif')).toBe(true)
    expect(isGiphyMediaUrl('https://media.giphy.com/media/x/giphy.gif')).toBe(true)
    expect(isGiphyMediaUrl('https://i.giphy.com/x.gif')).toBe(true)
    for (const bad of [
      'http://media.giphy.com/x.gif',
      'https://giphy.com/x.gif',
      'https://api.giphy.com/v1/gifs',
      'https://media.giphy.com.evil.com/x.gif',
      'https://evilgiphy.com/x.gif',
      'https://media.giphy.com:8443/x.gif',
      'https://user@media.giphy.com/x.gif',
      'https://media123.giphy.com/x.gif',
      42,
    ]) {
      expect(isGiphyMediaUrl(bad), String(bad)).toBe(false)
    }
  })
  it('validates ids', () => {
    expect(isGiphyId('xT9IgG50Fb7Mi0prBC')).toBe(true)
    for (const bad of ['', 'ab', '../x', 'a/b', 'a?b=1', 'a b', 'x'.repeat(41), 5, null]) {
      expect(isGiphyId(bad), String(bad)).toBe(false)
    }
  })
})

describe('isTrustedPage', () => {
  const origins = ['atrium://app']
  it('accepts the app and its query', () => {
    expect(isTrustedPage('atrium://app/index.html?chat=x', origins)).toBe(true)
    expect(isTrustedPage('atrium://app', origins)).toBe(true)
  })
  it('refuses lookalikes', () => {
    for (const url of [
      'atrium://app.evil.com/',
      'https://atrium.app/',
      'atrium://appx/',
      '',
      'about:blank',
    ]) {
      expect(isTrustedPage(url, origins), url).toBe(false)
    }
  })
})

describe('githubRepo', () => {
  it('reads owner and name', () => {
    expect(githubRepo('https://github.com/IAMichan/Atrium')).toEqual({
      owner: 'IAMichan',
      name: 'Atrium',
    })
    expect(githubRepo('https://github.com/a/b.git/')).toEqual({ owner: 'a', name: 'b' })
    expect(githubRepo('https://gitlab.com/a/b')).toBeNull()
    expect(githubRepo('nope')).toBeNull()
  })
})
