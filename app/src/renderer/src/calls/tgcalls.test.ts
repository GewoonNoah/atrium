import { describe, expect, it } from 'vitest'
import {
  readLocal,
  readMessage,
  usableCandidate,
  writeRemote,
  type InitialSetup,
  type MediaContent,
} from './tgcalls'

const FINGERPRINT = Array.from({ length: 32 }, () => 'AB').join(':')
const setup: InitialSetup = {
  '@type': 'InitialSetup',
  ufrag: 'abcd',
  pwd: 'abcdefghijklmnopqrstuvwx',
  renomination: false,
  fingerprints: [{ hash: 'sha-256', setup: 'passive', fingerprint: FINGERPRINT }],
}
const video: MediaContent = {
  type: 'video',
  ssrc: '4000000001',
  ssrcGroups: [{ semantics: 'FID', ssrcs: ['4000000001', '7'] }],
  payloadTypes: [
    {
      id: 100,
      name: 'H264',
      clockrate: 90000,
      channels: 0,
      parameters: { 'packetization-mode': '1', 'profile-level-id': '42e01f' },
      feedbackTypes: [
        { type: 'nack', subtype: '' },
        { type: 'nack', subtype: 'pli' },
      ],
    },
    {
      id: 101,
      name: 'rtx',
      clockrate: 90000,
      channels: 0,
      parameters: { apt: '100' },
      feedbackTypes: [],
    },
  ],
  rtpExtensions: [{ id: 3, uri: 'urn:3gpp:video-orientation' }],
}
const offer = (contents: unknown[]): unknown => ({
  '@type': 'NegotiateChannels',
  exchangeId: '12',
  contents,
})

describe('messages of the other app', () => {
  it('takes what the apps send, also when parts are left out', () => {
    expect(readMessage(setup)).toEqual(setup)
    expect(readMessage(offer([video]))).toEqual(offer([video]))
    const short = {
      type: 'audio',
      ssrc: '5',
      payloadTypes: [{ id: 111, name: 'opus', clockrate: 48000 }],
    }
    expect(readMessage(offer([short]))).toMatchObject({
      contents: [{ ssrcGroups: [], rtpExtensions: [], payloadTypes: [{ channels: 0 }] }],
    })
    expect(readMessage({ '@type': 'MediaState', muted: true, videoRotation: 90 })).toMatchObject({
      muted: true,
      videoState: 'inactive',
      videoRotation: 90,
    })
  })

  // Any of these could otherwise add lines of its own to the description of the call.
  const [codec] = video.payloadTypes
  it.each([
    ['no object', 'text'],
    ['something unknown', { '@type': 'Other' }],
    ['a line in the name', { ...setup, ufrag: 'abcd\r\na=x' }],
    ['no fingerprint', { ...setup, fingerprints: [] }],
    [
      'a line in the fingerprint',
      { ...setup, fingerprints: [{ hash: 'sha-256', fingerprint: `${FINGERPRINT}\n` }] },
    ],
    ['a stream without a number', offer([{ ...video, ssrc: '0' }])],
    ['a number that is too large', offer([{ ...video, ssrc: '4294967296' }])],
    ['the same stream twice', offer([video, video])],
    ['a line in a codec', offer([{ ...video, payloadTypes: [{ ...codec, name: 'H264\na=x' }] }])],
    [
      'a line in a setting',
      offer([{ ...video, payloadTypes: [{ ...codec, parameters: { a: '1\r\n' } }] }]),
    ],
    [
      'a second setting in one',
      offer([{ ...video, payloadTypes: [{ ...codec, parameters: { a: '1;b=2' } }] }]),
    ],
    ['repair of nothing', offer([{ ...video, payloadTypes: [video.payloadTypes[1]] }])],
    ['a line in an extension', offer([{ ...video, rtpExtensions: [{ id: 1, uri: 'a\nb' }] }])],
    ['too much', offer(Array.from({ length: 17 }, (_, i) => ({ ...video, ssrc: String(i + 1) })))],
    ['exchange zero', { ...(offer([]) as object), exchangeId: '0' }],
  ])('refuses %s', (_name, message) => {
    expect(readMessage(message)).toBeNull()
  })
})

it('only uses routes that a browser knows', () => {
  const line = 'candidate:1 1 udp 2 192.0.2.4 5000 typ host'
  expect(usableCandidate(`a=${line}`)).toBe(line)
  expect(usableCandidate(line.replace('192.0.2.4', '2001:db8::1'))).toContain('2001:db8::1')
  expect(usableCandidate(line.replace('192.0.2.4', 'reflector-1-2.reflector'))).toBeNull()
})

it('writes a description that reads back the same', () => {
  const sdp = writeRemote(
    setup,
    'passive',
    [
      { mid: 'r4000000001', kind: 'video', direction: 'sendonly', content: video },
      { mid: 'data', kind: 'application', direction: 'sendrecv', content: null },
    ],
    2,
  )
  expect(sdp).toContain('a=group:BUNDLE r4000000001 data\r\n')
  expect(sdp).toContain('a=rtcp-fb:100 nack\r\na=rtcp-fb:100 nack pli\r\n')
  expect(sdp).toContain('a=setup:passive\r\n')
  expect(sdp.split('\r\n').at(-1)).toBe('')
  const read = readLocal(sdp)
  expect(read).toMatchObject({ ufrag: setup.ufrag, pwd: setup.pwd })
  expect(read.sections[0]).toEqual({
    mid: 'r4000000001',
    kind: 'video',
    direction: 'sendonly',
    content: video,
  })
  expect(read.sections[1]?.content).toBeNull()
})
