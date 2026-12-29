import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import {
  allowedHosts,
  cookieDomainMatches,
  cookieScope,
  guardedScript,
  requestAllowed,
  hostWithin,
  loginTitle,
  pageAllowed,
  redirectValue,
} from './loginScope'

describe('login scope', () => {
  it('matches domains on a dot boundary', () => {
    expect(hostWithin('example.com', 'example.com')).toBe(true)
    expect(hostWithin('app.example.com', 'example.com')).toBe(true)
    expect(hostWithin('evilexample.com', 'example.com')).toBe(false)
    expect(hostWithin('example.com.evil.net', 'example.com')).toBe(false)
    expect(cookieDomainMatches('.example.com', 'example.com')).toBe(true)
    expect(cookieDomainMatches('notexample.com', 'example.com')).toBe(false)
    expect(cookieDomainMatches(undefined, 'example.com')).toBe(false)
  })
  it('defaults the cookie scope to the target host', () => {
    expect(cookieScope(undefined, 'login.example.com')).toBe('login.example.com')
    expect(cookieScope('.example.com', 'login.example.com')).toBe('example.com')
  })
  it('takes the address a sign-in ended on, and no other', () => {
    const end = /^https:\/\/login\.example\.com\/done\?/
    const allowed = ['login.example.com']
    const url = 'https://login.example.com/done?code=abc&state=x'
    expect(redirectValue(url, '', end, allowed)).toBe(url)
    expect(redirectValue(url, 'code', end, allowed)).toBe('abc')
    expect(redirectValue('https://login.example.com/start?next=done', '', end, allowed)).toBeNull()
    expect(redirectValue(url, '', end, ['example.org'])).toBeNull()
    expect(redirectValue(url, '', null, allowed)).toBeNull()
  })
  it('reads pages only on allowed https origins', () => {
    const allowed = allowedHosts('login.example.com', ['.example.com', undefined])
    expect(pageAllowed('https://login.example.com/x', allowed)).toBe(true)
    expect(pageAllowed('https://app.example.com/', allowed)).toBe(true)
    expect(pageAllowed('https://accounts.sso-provider.net/', allowed)).toBe(false)
    expect(pageAllowed('https://evilexample.com/', allowed)).toBe(false)
    expect(pageAllowed('http://login.example.com/', allowed)).toBe(false)
    expect(pageAllowed('nonsense', allowed)).toBe(false)
  })
  it('shows the host in the title', () => {
    expect(loginTitle('https://accounts.sso-provider.net/a?b=1')).toBe(
      'Sign in to accounts.sso-provider.net',
    )
    expect(loginTitle('')).toBe('Sign in')
  })
})

describe('guardedScript', () => {
  // Without eval, as on the pages of a Slack workspace.
  const run = (script: string, hostname: string, protocol = 'https:'): unknown =>
    runInNewContext(
      script,
      { location: { hostname, protocol } },
      { contextCodeGeneration: { strings: false } },
    )
  it('runs on an allowed host and returns the value', () => {
    const script = guardedScript('1 + 2', ['example.com'])
    expect(run(script, 'login.example.com')).toBe(3)
  })
  it('gives the value of the last expression, also after statements and before a comment', () => {
    const allowed = ['example.com']
    const code = 'function two() { return 2 }\nconst one = 1\none + two(); // done'
    expect(run(guardedScript(code, allowed), 'example.com')).toBe(3)
    expect(run(guardedScript('\n(globalThis.x ??= 5)\n', allowed), 'example.com')).toBe(5)
  })
  it('returns nothing when the page is on another host by the time it runs', () => {
    const script = guardedScript('localStorage', ['example.com'])
    expect(run(script, 'evil.net')).toBeNull()
    expect(run(script, 'evilexample.com')).toBeNull()
    expect(run(script, 'example.com', 'http:')).toBeNull()
  })
})

describe('requestAllowed', () => {
  it('only lets requests to the named hosts through', () => {
    const allowed = ['example.com']
    expect(requestAllowed('https://api.example.com/x', allowed)).toBe(true)
    expect(requestAllowed('https://tracker.net/x', allowed)).toBe(false)
  })
})
