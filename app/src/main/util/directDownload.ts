/**
 * Downloads a file over HTTP/1.1 with strict URL checks, stall detection and Range resume.
 *
 * Chromium's HTTP/2 stack stalls or drops large transfers from Hugging Face's Xet CDN with
 * ERR_HTTP2_PROTOCOL_ERROR, while HTTP/1.1 streams the same files cleanly. Used when no proxy
 * applies; proxied connections stay on Electron's session stack.
 */
import { createWriteStream, type WriteStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'

const MAX_REDIRECTS = 10
const DEFAULT_IDLE_MS = 30_000
const DEFAULT_RETRIES = 4
const DEFAULT_RETRY_DELAY_MS = 1_000
const MAX_RETRY_DELAY_MS = 5_000

export interface DirectDownloadOptions {
  file: string
  limit: number
  userAgent: string
  allowUrl: (url: string) => boolean
  /** Returns false when this URL should go through a proxy instead of directly. */
  isDirect?: (url: string) => Promise<boolean>
  /** Resume from bytes already present in `file` instead of requiring a new file. */
  resume?: boolean
  progress?: (bytes: number, total: number) => void
  signal?: AbortSignal
  idleMs?: number
  retries?: number
  retryDelayMs?: number
}

/** Signalled when a URL (or redirect) needs a proxy or Chromium's certificate store instead. */
export class DirectFallbackError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'DirectFallbackError'
  }
}

class NonRetryableError extends Error {}

const CERT_CODES = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
])

export function isCertificateError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' && CERT_CODES.has(code)
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308
}

/** Parses `bytes <start>-<end>/<total|*>` and returns total when `start` matches `offset`. */
export function parseContentRange(header: string | undefined, offset: number): number | null {
  if (!header) return null
  const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(header.trim())
  if (!match) return null
  if (Number(match[1]) !== offset) return null
  return match[3] === '*' ? 0 : Number(match[3])
}

/** True when a 416 response confirms the whole file is already on disk (`bytes *\/<written>`). */
export function isAlreadyComplete(header: string | undefined, written: number): boolean {
  if (!header || written <= 0) return false
  const match = /^bytes \*\/(\d+)$/i.exec(header.trim())
  return Boolean(match && Number(match[1]) === written)
}

function closeStream(out: WriteStream): Promise<void> {
  return new Promise((resolve) => {
    if (out.closed) return resolve()
    out.once('close', resolve)
    out.destroy()
  })
}

function finishStream(out: WriteStream): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      out.off('close', onClose)
      reject(error)
    }
    const onClose = (): void => {
      out.off('error', onError)
      resolve()
    }
    out.once('error', onError)
    out.once('close', onClose)
    out.end()
  })
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('The download was stopped.'))
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('The download was stopped.'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function fileSize(path: string): Promise<number> {
  return stat(path).then(
    (s) => s.size,
    () => 0,
  )
}

/** Streams a file over HTTP/1.1, resuming with Range requests across transient failures. */
export async function downloadDirect(url: string, options: DirectDownloadOptions): Promise<void> {
  const retries = options.retries ?? DEFAULT_RETRIES
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS
  let fresh = !options.resume

  for (let attempt = 0; ; attempt++) {
    if (options.signal?.aborted) throw new Error('The download was stopped.')
    const offset = fresh ? 0 : await fileSize(options.file)
    try {
      await downloadAttempt(url, options, offset, fresh)
      return
    } catch (error) {
      if (options.signal?.aborted) {
        throw new Error('The download was stopped.', { cause: error })
      }
      if (error instanceof DirectFallbackError) throw error
      if (isCertificateError(error)) {
        throw new DirectFallbackError('Direct TLS verification failed.', { cause: error })
      }
      if (error instanceof NonRetryableError) throw error
      if (attempt >= retries) throw error
      fresh = false
      const delay = Math.min(retryDelayMs * (attempt + 1), MAX_RETRY_DELAY_MS)
      await sleep(delay, options.signal)
    }
  }
}

async function downloadAttempt(
  startUrl: string,
  options: DirectDownloadOptions,
  offset: number,
  fresh: boolean,
): Promise<void> {
  const idleMs = options.idleMs ?? DEFAULT_IDLE_MS
  let currentUrl = startUrl

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    if (!options.allowUrl(currentUrl)) {
      throw new NonRetryableError('The download address is not allowed.')
    }
    if (options.isDirect && !(await options.isDirect(currentUrl))) {
      throw new DirectFallbackError('A proxy is configured for this address.')
    }
    const outcome = await fetchOnce(currentUrl, options, offset, fresh, idleMs)
    if (outcome.kind === 'done') return
    if (outcome.kind === 'restart') {
      offset = 0
      fresh = false
      redirects -= 1
      continue
    }
    currentUrl = outcome.location
  }
  throw new NonRetryableError('Too many redirects.')
}

type AttemptOutcome =
  { kind: 'done' } | { kind: 'restart' } | { kind: 'redirect'; location: string }

function fetchOnce(
  url: string,
  options: DirectDownloadOptions,
  offset: number,
  fresh: boolean,
  idleMs: number,
): Promise<AttemptOutcome> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url)
    const send = parsed.protocol === 'http:' ? httpRequest : httpsRequest
    const headers: Record<string, string> = {
      'User-Agent': options.userAgent,
      'Accept-Encoding': 'identity',
    }
    if (offset > 0) headers.Range = `bytes=${offset}-`

    let req: ClientRequest | null = null
    let out: WriteStream | null = null
    let idle: NodeJS.Timeout | null = null
    let settled = false

    const cleanup = (): void => {
      if (idle) clearTimeout(idle)
      idle = null
      options.signal?.removeEventListener('abort', onAbort)
    }

    const fail = (error: Error, flush = false): void => {
      if (settled) return
      settled = true
      cleanup()
      req?.destroy()
      const finish = (): void => reject(error)
      if (!out) return finish()
      const done = flush ? finishStream(out).catch(() => closeStream(out!)) : closeStream(out)
      void done.then(finish)
    }

    const succeed = (outcome: AttemptOutcome): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve(outcome)
    }

    const alive = (): void => {
      if (idle) clearTimeout(idle)
      idle = setTimeout(() => fail(new Error('The download stalled.'), true), idleMs)
    }

    const onAbort = (): void => fail(new Error('The download was stopped.'))
    if (options.signal?.aborted) return onAbort()
    options.signal?.addEventListener('abort', onAbort)

    req = send(parsed, { method: 'GET', headers, agent: false }, (res: IncomingMessage) => {
      alive()
      const status = res.statusCode ?? 0

      if (isRedirect(status)) {
        const location = res.headers.location
        res.resume()
        if (!location) return fail(new NonRetryableError(`Status ${status}`))
        try {
          return succeed({ kind: 'redirect', location: new URL(location, url).toString() })
        } catch {
          return fail(new NonRetryableError('Invalid redirect address.'))
        }
      }

      if (status === 416 && offset > 0) {
        res.resume()
        if (isAlreadyComplete(res.headers['content-range'], offset)) {
          options.progress?.(offset, offset)
          return succeed({ kind: 'done' })
        }
        return succeed({ kind: 'restart' })
      }

      const resuming = status === 206 && offset > 0
      if (status !== 200 && !resuming) {
        res.resume()
        const retryable = status === 408 || status === 429 || status >= 500
        const err = new Error(`Status ${status}`)
        return fail(retryable ? err : new NonRetryableError(err.message))
      }

      let base = 0
      let total = Number(res.headers['content-length']) || 0
      if (resuming) {
        const parsedTotal = parseContentRange(res.headers['content-range'], offset)
        if (parsedTotal === null) {
          res.resume()
          return succeed({ kind: 'restart' })
        }
        base = offset
        total = parsedTotal || (total ? offset + total : 0)
      }

      const encoding = res.headers['content-encoding']?.toLowerCase()
      if (encoding && encoding !== 'identity') {
        res.resume()
        return fail(new DirectFallbackError(`Unexpected content-encoding: ${encoding}`))
      }

      const expected = Number(res.headers['content-length']) || 0
      if (base + expected > options.limit) {
        res.resume()
        return fail(new NonRetryableError('The download is too large.'))
      }

      const flags = resuming ? 'a' : fresh ? 'wx' : 'w'
      out = createWriteStream(options.file, { flags })
      out.on('error', (error: Error) => fail(error))

      let received = 0
      res.on('data', (chunk: Buffer) => {
        if (settled) return
        alive()
        received += chunk.length
        const written = base + received
        if (written > options.limit) {
          return fail(new NonRetryableError('The download is too large.'))
        }
        if (out && !out.write(chunk)) {
          res.pause()
          out.once('drain', () => {
            if (!settled) {
              alive()
              res.resume()
            }
          })
        }
        options.progress?.(written, total)
      })
      res.on('error', (error: Error) => fail(error, true))
      res.on('aborted', () => fail(new Error('The connection was cut off.'), true))
      res.on('close', () => {
        if (!settled && !res.complete) fail(new Error('The connection was cut off.'), true)
      })
      res.on('end', () => {
        if (settled) return
        if (!res.complete || (expected > 0 && received !== expected)) {
          return fail(new Error('The connection was cut off.'), true)
        }
        if (idle) clearTimeout(idle)
        idle = null
        const stream = out
        if (!stream) return succeed({ kind: 'done' })
        void finishStream(stream).then(
          () => succeed({ kind: 'done' }),
          (error: Error) => fail(error),
        )
      })
    })

    req.on('error', (error: Error) => fail(error, true))
    alive()
    req.end()
  })
}
