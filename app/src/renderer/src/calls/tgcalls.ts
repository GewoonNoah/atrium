/**
 * What two Telegram apps tell each other to set up a call (tgcalls, version 2), and how that maps to
 * the session descriptions (SDP) that a browser understands. Telegram sends no SDP: each side only
 * describes the channels it sends itself, so the description of the other side is written here.
 */
export interface InitialSetup {
  '@type': 'InitialSetup'
  ufrag: string
  pwd: string
  renomination: boolean
  fingerprints: { hash: string; setup: string; fingerprint: string }[]
}

export interface PayloadType {
  id: number
  name: string
  clockrate: number
  channels: number
  parameters: Record<string, string>
  /** `subtype` is always there, also when empty: the apps refuse the message without it. */
  feedbackTypes: { type: string; subtype: string }[]
}

/** One channel, described by who sends on it. */
export interface MediaContent {
  type: 'audio' | 'video'
  ssrc: string
  ssrcGroups: { semantics: string; ssrcs: string[] }[]
  payloadTypes: PayloadType[]
  rtpExtensions: { id: number; uri: string }[]
}

export interface NegotiateChannels {
  '@type': 'NegotiateChannels'
  exchangeId: string
  contents: MediaContent[]
}

export interface Candidates {
  '@type': 'Candidates'
  candidates: { sdpString: string }[]
}

export interface MediaState {
  '@type': 'MediaState'
  muted: boolean
  videoState: 'inactive' | 'active' | 'suspended'
  videoRotation: number
  screencastState: 'inactive' | 'active' | 'suspended'
  lowBattery: boolean
}

export type TgMessage = InitialSetup | NegotiateChannels | Candidates | MediaState

// Everything below comes from somebody else's app and ends up in lines of SDP. One part that is not
// what it should be drops the whole message.

class Refused extends Error {}

type Raw = Record<string, unknown>

function object(value: unknown): Raw {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Refused()
  return value as Raw
}

function list(value: unknown, most: number): Raw[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > most) throw new Refused()
  return value.map(object)
}

function word(value: unknown, shape: RegExp): string {
  const text = value ?? ''
  if (typeof text !== 'string' || !shape.test(text)) throw new Refused()
  return text
}

function whole(value: unknown, least: number, most: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < least || value > most)
    throw new Refused()
  return value
}

/** The number of a stream. JSON has it as text, because it does not fit in a signed number. */
function ssrcOf(value: unknown): string {
  const text = typeof value === 'number' ? String(value) : word(value, /^\d{1,10}$/)
  whole(Number(text), 1, 0xffffffff)
  return String(Number(text))
}

function unique<T>(values: T[]): T[] {
  if (new Set(values).size !== values.length) throw new Refused()
  return values
}

const TOKEN = /^[A-Za-z0-9._-]{1,64}$/
const STATE = /^(inactive|active|suspended)?$/

function payloadType(raw: Raw): PayloadType {
  const parameters: Record<string, string> = {}
  const given = Object.entries(object(raw.parameters ?? {}))
  if (given.length > 32) throw new Refused()
  for (const [key, value] of given)
    parameters[word(key, /^[A-Za-z0-9._-]{0,64}$/)] = word(value, /^[A-Za-z0-9._+/=,:-]{0,256}$/)
  return {
    id: whole(raw.id, 0, 127),
    name: word(raw.name, TOKEN),
    clockrate: whole(raw.clockrate, 1, 1_000_000),
    channels: whole(raw.channels ?? 0, 0, 8),
    parameters,
    feedbackTypes: list(raw.feedbackTypes, 16).map((f) => ({
      type: word(f.type, TOKEN),
      subtype: word(f.subtype, /^[A-Za-z0-9._-]{0,64}$/),
    })),
  }
}

function content(raw: Raw): MediaContent {
  if (raw.type !== 'audio' && raw.type !== 'video') throw new Refused()
  const payloadTypes = list(raw.payloadTypes, 64).map(payloadType)
  const ids = unique(payloadTypes.map((p) => p.id))
  for (const p of payloadTypes)
    if (p.parameters.apt !== undefined && !ids.includes(Number(p.parameters.apt)))
      throw new Refused()
  const rtpExtensions = list(raw.rtpExtensions, 32).map((e) => ({
    id: whole(e.id, 1, 255),
    uri: word(e.uri, /^[\x21-\x7e]{1,256}$/),
  }))
  unique(rtpExtensions.map((e) => e.id))
  return {
    type: raw.type,
    ssrc: ssrcOf(raw.ssrc),
    ssrcGroups: list(raw.ssrcGroups, 8).map((g) => {
      if (!Array.isArray(g.ssrcs) || g.ssrcs.length > 8) throw new Refused()
      return { semantics: word(g.semantics, TOKEN), ssrcs: unique(g.ssrcs.map(ssrcOf)) }
    }),
    payloadTypes,
    rtpExtensions,
  }
}

function read(raw: Raw): TgMessage | null {
  switch (raw['@type']) {
    case 'InitialSetup': {
      const fingerprints = list(raw.fingerprints, 8).map((f) => ({
        hash: word(f.hash, /^sha-(1|224|256|384|512)$/i),
        setup: word(f.setup, /^[a-z]{0,16}$/),
        fingerprint: word(f.fingerprint, /^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){19,63}$/),
      }))
      // Without it nobody could tell whether the sound comes from who the key was made with.
      if (fingerprints.length === 0) throw new Refused()
      return {
        '@type': 'InitialSetup',
        ufrag: word(raw.ufrag, /^[A-Za-z0-9+/=_-]{4,256}$/),
        pwd: word(raw.pwd, /^[A-Za-z0-9+/=_-]{22,256}$/),
        renomination: raw.renomination === true,
        fingerprints,
      }
    }
    case 'NegotiateChannels': {
      const contents = list(raw.contents, 16).map(content)
      unique(contents.map((c) => c.ssrc))
      const exchangeId = String(raw.exchangeId)
      return {
        '@type': 'NegotiateChannels',
        exchangeId: word(exchangeId, /^[1-9]\d{0,9}$/),
        contents,
      }
    }
    case 'Candidates':
      return {
        '@type': 'Candidates',
        candidates: list(raw.candidates, 64).map((c) => ({
          sdpString: word(c.sdpString, /^[\x20-\x7e]{1,1024}$/),
        })),
      }
    case 'MediaState':
      return {
        '@type': 'MediaState',
        muted: raw.muted === true,
        videoState: (word(raw.videoState, STATE) || 'inactive') as MediaState['videoState'],
        videoRotation: [90, 180, 270].includes(Number(raw.videoRotation))
          ? Number(raw.videoRotation)
          : 0,
        screencastState: (word(raw.screencastState, STATE) ||
          'inactive') as MediaState['screencastState'],
        lowBattery: raw.lowBattery === true,
      }
  }
  return null
}

/** A message of the other app, or null when there is something wrong with it. */
export function readMessage(raw: unknown): TgMessage | null {
  try {
    return read(object(raw))
  } catch (error) {
    if (error instanceof Refused) return null
    throw error
  }
}

/** A route that a browser can use. Relays of Telegram itself have a name, and a protocol of their own. */
export function usableCandidate(line: string): string | null {
  const text = line.trim().replace(/^a=/, '')
  const address = text.replace(/^candidate:/, '').split(/\s+/)[4] ?? ''
  if (!/^[\d.]+$/.test(address) && !/^[0-9a-f:.]*:[0-9a-f:.]*$/i.test(address)) return null
  return text.startsWith('candidate:') ? text : `candidate:${text}`
}

/** One channel in a session description. */
export interface Section {
  mid: string
  kind: 'audio' | 'video' | 'application'
  direction: 'sendonly' | 'recvonly' | 'sendrecv' | 'inactive'
  /** Null for the data channel. */
  content: MediaContent | null
}

export interface LocalDescription {
  ufrag: string
  pwd: string
  fingerprints: { hash: string; fingerprint: string }[]
  sections: Section[]
}

/** What the peers here can send and show. Others, such as H.265, only make a call fail. */
const KNOWN = new Set(['opus', 'h264', 'vp8', 'vp9', 'av1', 'rtx'])

/** Without the codecs that are not used here, and the repair streams (rtx) of those. */
export function knownOnly(c: MediaContent): MediaContent {
  const known = c.payloadTypes.filter((p) => KNOWN.has(p.name.toLowerCase()))
  const ids = new Set(known.filter((p) => p.name.toLowerCase() !== 'rtx').map((p) => String(p.id)))
  return {
    ...c,
    payloadTypes: known.filter(
      (p) => p.name.toLowerCase() !== 'rtx' || ids.has(p.parameters.apt ?? ''),
    ),
  }
}

/** Streams are told apart by their number (SSRC); the apps of Telegram do not know these labels. */
const LABELS = /sdes:(mid|rtp-stream-id|repaired-rtp-stream-id)$/

function readSection(lines: string[]): Section {
  const [kind = '', port, , ...formats] = (lines[0] ?? '').slice(2).split(' ')
  const values = (name: string): string[] =>
    lines.filter((l) => l.startsWith(`a=${name}:`)).map((l) => l.slice(name.length + 3))
  const direction =
    port === '0'
      ? 'inactive'
      : ((['sendonly', 'recvonly', 'inactive'] as const).find((d) => lines.includes(`a=${d}`)) ??
        'sendrecv')
  const mid = values('mid')[0] ?? ''
  if (kind !== 'audio' && kind !== 'video')
    return { mid, kind: 'application', direction, content: null }

  const types = new Map<string, PayloadType>()
  for (const line of values('rtpmap')) {
    const [id = '', codec = ''] = line.split(' ')
    const [name = '', clockrate, channels] = codec.split('/')
    types.set(id, {
      id: Number(id),
      name,
      clockrate: Number(clockrate),
      channels: Number(channels ?? 0),
      parameters: {},
      feedbackTypes: [],
    })
  }
  for (const line of values('fmtp')) {
    const at = line.indexOf(' ')
    const type = types.get(line.slice(0, at))
    if (!type) continue
    for (const pair of line.slice(at + 1).split(';')) {
      const is = pair.indexOf('=')
      if (pair.trim())
        type.parameters[is < 0 ? '' : pair.slice(0, is).trim()] = pair.slice(is + 1).trim()
    }
  }
  for (const line of values('rtcp-fb')) {
    const [id = '', type = '', ...rest] = line.split(' ')
    const feedback = { type, subtype: rest.join(' ') }
    if (id === '*') for (const t of types.values()) t.feedbackTypes.push(feedback)
    else types.get(id)?.feedbackTypes.push(feedback)
  }
  return {
    mid,
    kind,
    direction,
    content: knownOnly({
      type: kind,
      ssrc: (values('ssrc')[0] ?? '').split(' ')[0] ?? '',
      ssrcGroups: values('ssrc-group').map((line) => {
        const [semantics = '', ...ssrcs] = line.split(' ')
        return { semantics, ssrcs }
      }),
      payloadTypes: formats.flatMap((id) => types.get(id) ?? []),
      rtpExtensions: values('extmap')
        .map((line) => {
          const [id = '', uri = ''] = line.split(' ')
          return { id: Number(id.split('/')[0]), uri }
        })
        .filter((e) => !LABELS.test(e.uri)),
    }),
  }
}

/** Reads a description that this browser made. */
export function readLocal(sdp: string): LocalDescription {
  const parts = sdp.split(/\r?\n(?=m=)/).map((p) => p.split(/\r?\n/).filter(Boolean))
  const all = parts.flat()
  const first = (name: string): string =>
    all.find((l) => l.startsWith(`a=${name}:`))?.slice(name.length + 3) ?? ''
  const [hash = '', fingerprint = ''] = first('fingerprint').split(' ')
  return {
    ufrag: first('ice-ufrag'),
    pwd: first('ice-pwd'),
    fingerprints: [{ hash, fingerprint }],
    sections: parts.slice(1).map(readSection),
  }
}

/** Writes the description of the other side, for the browser here. */
export function writeRemote(
  setup: InitialSetup,
  /** Which side of the encryption the other one is: the caller always starts it. */
  role: 'active' | 'passive',
  sections: Section[],
  version: number,
): string {
  const lines = [
    'v=0',
    `o=- 1 ${version} IN IP4 127.0.0.1`,
    's=-',
    't=0 0',
    `a=group:BUNDLE ${sections.map((s) => s.mid).join(' ')}`,
    'a=extmap-allow-mixed',
    'a=msid-semantic: WMS *',
  ]
  for (const { mid, kind, direction, content: c } of sections) {
    lines.push(
      c
        ? `m=${kind} 9 UDP/TLS/RTP/SAVPF ${c.payloadTypes.map((p) => p.id).join(' ')}`
        : 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
      'c=IN IP4 0.0.0.0',
      `a=ice-ufrag:${setup.ufrag}`,
      `a=ice-pwd:${setup.pwd}`,
      'a=ice-options:trickle',
      ...setup.fingerprints.map((f) => `a=fingerprint:${f.hash} ${f.fingerprint}`),
      `a=setup:${role}`,
      `a=mid:${mid}`,
    )
    if (!c) {
      lines.push('a=sctp-port:5000', 'a=max-message-size:262144')
      continue
    }
    lines.push(...c.rtpExtensions.map((e) => `a=extmap:${e.id} ${e.uri}`))
    lines.push(`a=${direction}`, 'a=rtcp-mux', 'a=rtcp-rsize')
    for (const p of c.payloadTypes) {
      lines.push(
        `a=rtpmap:${p.id} ${p.name}/${p.clockrate}${p.channels > 1 ? `/${p.channels}` : ''}`,
      )
      for (const f of p.feedbackTypes)
        lines.push(`a=rtcp-fb:${p.id} ${f.type}${f.subtype && ` ${f.subtype}`}`)
      const parameters = Object.entries(p.parameters)
      if (parameters.length > 0)
        lines.push(`a=fmtp:${p.id} ${parameters.map(([k, v]) => (k ? `${k}=${v}` : v)).join(';')}`)
    }
    if (direction !== 'sendonly') continue
    lines.push(`a=msid:${mid} ${mid}`)
    const ssrcs = new Set([c.ssrc])
    for (const group of c.ssrcGroups) {
      lines.push(`a=ssrc-group:${group.semantics} ${group.ssrcs.join(' ')}`)
      for (const ssrc of group.ssrcs) ssrcs.add(ssrc)
    }
    for (const ssrc of ssrcs) lines.push(`a=ssrc:${ssrc} cname:${mid}`)
  }
  return `${lines.join('\r\n')}\r\n`
}
