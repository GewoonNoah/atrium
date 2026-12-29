import type { AiChatParams, AiHearParams, AiTranscribeParams, CoreConnection } from '../shared/ipc'
import { HttpError, httpRequest, type HttpResult } from './http'
import type { Secrets } from './secrets'
import { decideKey } from './util/keyOrigin'
import { bareCoreMediaUrl, isCoreMediaUrl, parseAiBase } from './util/urls'
import { modelNames } from './util/modelNames'
import { scrub, truncate } from './util/text'

const CHAT_TIMEOUT_MS = 90_000
const TRANSCRIBE_TIMEOUT_MS = 180_000
const HEAR_TIMEOUT_MS = 20_000
const MODELS_TIMEOUT_MS = 4000
/** Enough for a suggestion, also when the model thinks a little first. */
const SOON_TOKENS = 600
const HEAR_LIMIT = 8 * 1024 * 1024
const REPLY_LIMIT = 4 * 1024 * 1024
const AUDIO_LIMIT = 25 * 1024 * 1024
const MAX_MESSAGES = 200
const MAX_CHARS = 400_000

type Roles = AiChatParams['messages'][number]['role']
const ROLES: Roles[] = ['system', 'user', 'assistant']

/** Throws when the shape is wrong; the renderer should never send this. */
function checkChat(params: AiChatParams): void {
  const ok =
    params &&
    typeof params.model === 'string' &&
    params.model.length > 0 &&
    params.model.length <= 200 &&
    Array.isArray(params.messages) &&
    params.messages.length > 0 &&
    params.messages.length <= MAX_MESSAGES &&
    params.messages.every((m) => m && ROLES.includes(m.role) && typeof m.content === 'string')
  if (!ok) throw new Error('Choose a model for the AI service in Settings.')
  if (params.messages.reduce((n, m) => n + m.content.length, 0) > MAX_CHARS) {
    throw new Error('That is too much text for the AI service. Try a shorter selection.')
  }
}

function failure(result: HttpResult, key: string | null): Error {
  const { status } = result
  if (status === 401 || status === 403) {
    return new Error('The AI service did not accept your key. Check it in Settings.')
  }
  if (status === 404) {
    return new Error(
      'The AI service has nothing at this address or no such model. Check both in Settings.',
    )
  }
  if (status === 413) return new Error('That is too large for the AI service.')
  if (status === 429) {
    return new Error(
      'The AI service says you are asking too much or are out of credit. Try again later.',
    )
  }
  if (status >= 500)
    return new Error('The AI service has a problem right now. Try again in a moment.')
  let detail = ''
  try {
    const body = JSON.parse(result.body.toString('utf8')) as {
      error?: { message?: unknown } | string
    }
    const message = typeof body.error === 'string' ? body.error : body.error?.message
    if (typeof message === 'string') detail = truncate(scrub(message, [key ?? undefined]), 200)
  } catch {
    // No readable detail.
  }
  return new Error(
    detail ? `The AI service refused this: ${detail}` : `The AI service refused this (${status}).`,
  )
}

function networkFailure(error: unknown): Error {
  if (error instanceof HttpError) {
    if (error.kind === 'timeout')
      return new Error('The AI service took too long to answer. Try again.')
    if (error.kind === 'too-large') return new Error('The AI service sent back too much data.')
  }
  return new Error('Could not reach the AI service. Check the address and your connection.')
}

async function target(
  secrets: Secrets,
  baseUrl: unknown,
): Promise<{ base: string; key: string | null }> {
  const parsed = parseAiBase(baseUrl)
  if ('error' in parsed) throw new Error(parsed.error)
  const stored = await secrets.get('ai')
  const decision = decideKey(!!stored, stored ? await secrets.origin('ai') : null, parsed.base)
  if (!decision.send && decision.error) throw new Error(decision.error)
  return { base: parsed.base, key: decision.send ? stored : null }
}

function authHeaders(key: string | null): Record<string, string> {
  return key ? { Authorization: `Bearer ${key}` } : {}
}

/** A program on this computer or in its network. It never gets a key. */
function ownBase(baseUrl: unknown): string {
  const parsed = parseAiBase(baseUrl)
  if ('error' in parsed) throw new Error(parsed.error)
  if (!parsed.local) throw new Error('That address is not on this computer or in your own network.')
  return parsed.base
}

/** Some models think out loud first; that is not part of the answer. */
const withoutThinking = (text: string): string => text.replace(/^\s*<think>[^]*?(<\/think>|$)/i, '')

/** The names of the models that a program such as Ollama or LM Studio has. */
export async function aiModels(baseUrl: unknown): Promise<string[]> {
  const base = ownBase(baseUrl)
  let result: HttpResult
  try {
    result = await httpRequest({
      url: `${base}/models`,
      headers: { Accept: 'application/json' },
      timeoutMs: MODELS_TIMEOUT_MS,
      maxBytes: REPLY_LIMIT,
    })
  } catch (error) {
    throw networkFailure(error)
  }
  if (result.status < 200 || result.status >= 300) throw failure(result, null)
  return modelNames(result.body.toString('utf8'))
}

export async function aiChat(secrets: Secrets, params: AiChatParams): Promise<string> {
  const { base, key } = params?.own
    ? { base: ownBase(params.baseUrl), key: null }
    : await target(secrets, params?.baseUrl)
  checkChat(params)
  let result: HttpResult
  try {
    result = await httpRequest({
      url: `${base}/chat/completions`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...authHeaders(key),
      },
      body: Buffer.from(
        JSON.stringify({
          model: params.model,
          messages: params.messages,
          stream: false,
          // Services on the internet differ in how they call this; programs on a computer do not.
          ...(params.own && params.soon && { max_tokens: SOON_TOKENS }),
        }),
      ),
      timeoutMs: CHAT_TIMEOUT_MS,
      maxBytes: REPLY_LIMIT,
    })
  } catch (error) {
    throw networkFailure(error)
  }
  if (result.status < 200 || result.status >= 300) throw failure(result, key)
  try {
    const json = JSON.parse(result.body.toString('utf8')) as {
      choices?: { message?: { content?: unknown } }[]
    }
    const content = json.choices?.[0]?.message?.content
    const text = Array.isArray(content)
      ? content
          .map((part: { text?: unknown }) => (typeof part?.text === 'string' ? part.text : ''))
          .join('')
      : content
    const answer = typeof text === 'string' ? withoutThinking(text).trim() : ''
    if (answer) return answer
  } catch {
    // Falls through to the error below.
  }
  throw new Error(
    'The AI service sent an answer Atrium cannot read. Check the address in Settings.',
  )
}

const EXTENSIONS: Record<string, string> = {
  'audio/ogg': 'ogg',
  'audio/opus': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/webm': 'webm',
  'audio/flac': 'flac',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
}

function multipart(
  fields: Record<string, string>,
  file: { name: string; type: string; data: Buffer },
): { body: Buffer; contentType: string } {
  const boundary = `----atrium${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`
  const parts: Buffer[] = []
  for (const [name, value] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      ),
    )
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`,
    ),
    file.data,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  )
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` }
}

export async function aiTranscribe(
  secrets: Secrets,
  params: AiTranscribeParams,
  core: CoreConnection | null,
): Promise<string> {
  if (!params || typeof params.model !== 'string' || !params.model || params.model.length > 200) {
    throw new Error('Choose a transcription model in Settings.')
  }
  if (!core || !isCoreMediaUrl(params.mediaUrl, core.baseUrl)) {
    throw new Error('Atrium can only transcribe its own voice messages.')
  }
  const { base, key } = await target(secrets, params.baseUrl)

  let audio: HttpResult
  try {
    audio = await httpRequest({
      url: bareCoreMediaUrl(params.mediaUrl),
      headers: { Authorization: `Bearer ${core.token}` },
      timeoutMs: 60_000,
      maxBytes: AUDIO_LIMIT,
    })
  } catch (error) {
    if (error instanceof HttpError && error.kind === 'too-large') {
      throw new Error('This audio is too large to transcribe (25 MB at most).', { cause: error })
    }
    throw new Error('Could not read this voice message. Try again.', { cause: error })
  }
  if (audio.status !== 200) throw new Error('Could not read this voice message. Try again.')

  const type = (audio.headers['content-type'] ?? 'audio/ogg').split(';')[0]?.trim() || 'audio/ogg'
  return toText(base, key, TRANSCRIBE_TIMEOUT_MS, { model: params.model }, type, audio.body)
}

/** Names of contacts out of a window: short ones, and not more than a sentence can need. */
export const nameList = (names: unknown): string[] =>
  Array.isArray(names)
    ? names.filter((n): n is string => typeof n === 'string' && n.length <= 100).slice(0, 400)
    : []

/** What a service reads of a hint is little, and it keeps the end. */
const HINT_LIMIT = 700

/** Hands-free: what was just said. Shorter patience, because someone waits for an answer. */
export async function aiHear(secrets: Secrets, params: AiHearParams): Promise<string> {
  if (!params || typeof params.model !== 'string' || !params.model || params.model.length > 200) {
    throw new Error('Choose a transcription model in Settings.')
  }
  const { audio, language } = params
  if (!(audio instanceof ArrayBuffer) || audio.byteLength === 0 || audio.byteLength > HEAR_LIMIT) {
    throw new Error('That recording is too long.')
  }
  const { base, key } = await target(secrets, params.baseUrl)
  const fields = {
    model: params.model,
    language: language === 'nl' ? 'nl' : 'en',
    // Names that a dictionary does not have.
    prompt: hint(nameList(params.names)),
  }
  return toText(base, key, HEAR_TIMEOUT_MS, fields, 'audio/wav', Buffer.from(audio))
}

function hint(names: string[]): string {
  let text = 'Atrium, T3 Code, appje, WhatsApp.'
  for (const name of names) {
    if (text.length + name.length + 2 > HINT_LIMIT) break
    text = `${name}, ${text}`
  }
  return text
}

async function toText(
  base: string,
  key: string | null,
  timeoutMs: number,
  fields: Record<string, string>,
  type: string,
  data: Buffer,
): Promise<string> {
  const upload = multipart(
    { ...fields, response_format: 'json' },
    { name: `voice.${EXTENSIONS[type] ?? 'ogg'}`, type, data },
  )
  let result: HttpResult
  try {
    result = await httpRequest({
      url: `${base}/audio/transcriptions`,
      method: 'POST',
      headers: {
        'Content-Type': upload.contentType,
        Accept: 'application/json',
        ...authHeaders(key),
      },
      body: upload.body,
      timeoutMs,
      maxBytes: REPLY_LIMIT,
    })
  } catch (error) {
    throw networkFailure(error)
  }
  if (result.status < 200 || result.status >= 300) throw failure(result, key)
  try {
    const text = (JSON.parse(result.body.toString('utf8')) as { text?: unknown }).text
    if (typeof text === 'string') return text.trim()
  } catch {
    // Falls through.
  }
  throw new Error(
    'The AI service sent an answer Atrium cannot read. Check the address in Settings.',
  )
}
