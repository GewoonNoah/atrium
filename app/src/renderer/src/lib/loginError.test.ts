import { describe, expect, it } from 'vitest'
import { friendlyError } from './loginError'

const offline = 'Atrium could not reach Discord. Check your internet connection, then try again.'

describe('friendlyError', () => {
  it.each([
    'dial tcp: lookup discord.com: no such host',
    'dial tcp 127.0.0.1:443: connect: connection refused',
    'No connection could be made because the target machine actively refused it.',
    'context deadline exceeded',
    'unexpected EOF',
  ])('blames the connection for: %s', (text) => {
    expect(friendlyError(text, 'Discord')).toBe(offline)
  })

  it('shows what a network says when it refuses an account', () => {
    const text =
      'Discord refused access to this account. Check the account on Discord, then try again.'
    expect(friendlyError(text, 'Discord')).toBe(text)
  })

  it.each([
    'discord remoteauth failed: timed out after 2m30s',
    'discord remoteauth failed: failed to get reader: received close frame: status = StatusCode(4003) and reason = "Handshake Timeout"',
  ])('says that a QR code of Discord ran out: %s', (text) => {
    expect(friendlyError(text, 'Discord')).toBe(
      'This sign-in took too long and was closed. Start again to get a new one.',
    )
  })

  it('still blames the connection when Discord could not be reached after the scan', () => {
    const text =
      'discord remoteauth failed: Post "https://discord.com": net/http: TLS handshake timeout'
    expect(friendlyError(text, 'Discord')).toBe(offline)
  })
})
