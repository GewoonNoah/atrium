import { createWriteStream, type WriteStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { app, net, type Session } from 'electron'
import { proxyLogin } from './proxy'
import {
  DirectFallbackError,
  downloadDirect,
  isAlreadyComplete,
  parseContentRange,
} from './util/directDownload'

export const userAgent = (): string => `Atrium/${app.getVersion()}`

const SESSION_RETRIES = 4
const SESSION_IDLE_MS = 60_000
const RETRY_DELAY_MS = 1_000

export interface DownloadOptions {
  file?: string
  limit: number
  progress?: (bytes: number, total: number) => void
  signal?: AbortSignal
  /** When given alongside `file`, direct connections stream over HTTP/1.1 with Range resume. */
  allowUrl?: (url: string) => boolean
  /** Resume from bytes already present in `file` instead of requiring a new file. */
  resume?: boolean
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

class NonRetryableSessionError extends Error {}
class RangeResetError extends Error {}

/** Streams a file from the internet to disk, or returns it as text when no file is given. */
export async function downloadTo(
  ses: Session,
  url: string,
  options: DownloadOptions,
): Promise<string> {
  let fromFallback = false
  if (options.file && options.allowUrl) {
    const isDirect = async (target: string): Promise<boolean> =>
      (await ses.resolveProxy(target)).trim().toUpperCase() === 'DIRECT'
    if (await isDirect(url)) {
      try {
        await downloadDirect(url, {
          file: options.file,
          limit: options.limit,
          userAgent: userAgent(),
          allowUrl: options.allowUrl,
          isDirect,
          resume: options.resume,
          progress: options.progress,
          signal: options.signal,
        })
        return ''
      } catch (error) {
        if (options.signal?.aborted || !(error instanceof DirectFallbackError)) throw error
        fromFallback = true
      }
    }
  }

  if (!options.file) {
    return downloadOnce(ses, url, options, 0, true)
  }

  let fresh = !fromFallback && !options.resume
  let resetOffset = false
  for (let attempt = 0; ; attempt++) {
    if (options.signal?.aborted) throw new Error('The download was stopped.')
    const offset = fresh || resetOffset ? 0 : await fileSize(options.file)
    resetOffset = false
    try {
      return await downloadOnce(ses, url, options, offset, fresh)
    } catch (error) {
      if (options.signal?.aborted) {
        throw new Error('The download was stopped.', { cause: error })
      }
      if (error instanceof NonRetryableSessionError || attempt >= SESSION_RETRIES) throw error
      if (error instanceof RangeResetError) resetOffset = true
      fresh = false
      await sleep(Math.min(RETRY_DELAY_MS * (attempt + 1), 5_000), options.signal)
    }
  }
}

function downloadOnce(
  ses: Session,
  url: string,
  options: DownloadOptions,
  offset: number,
  fresh: boolean,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const request = net.request({ url, session: ses, redirect: 'follow' })
    request.setHeader('User-Agent', userAgent())
    if (options.file && offset > 0) request.setHeader('Range', `bytes=${offset}-`)

    let out: WriteStream | null = null
    const text: Buffer[] = []
    let idle: NodeJS.Timeout | null = null
    let settled = false

    const cleanup = (): void => {
      if (idle) clearTimeout(idle)
      idle = null
      options.signal?.removeEventListener('abort', stop)
    }

    const fail = (error: Error, flush = false): void => {
      if (settled) return
      settled = true
      cleanup()
      request.abort()
      const done = (): void => reject(error)
      if (!out) return done()
      const closed = flush ? finishStream(out).catch(() => closeStream(out!)) : closeStream(out)
      void closed.then(done)
    }

    const succeed = (result: string): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }

    const stop = (): void => fail(new Error('The download was stopped.'))
    const alive = (): void => {
      if (idle) clearTimeout(idle)
      idle = setTimeout(() => fail(new Error('The download stalled.'), true), SESSION_IDLE_MS)
    }

    request.on('login', (authInfo, callback) => {
      const login = proxyLogin(authInfo)
      if (login) callback(login.user, login.password)
      else callback()
    })
    request.on('error', (error) => fail(error, true))
    request.on('response', (response) => {
      alive()
      const status = response.statusCode
      const header = (name: string): string | undefined => [response.headers[name]].flat()[0]

      if (options.file && status === 416 && offset > 0) {
        if (isAlreadyComplete(header('content-range'), offset)) {
          options.progress?.(offset, offset)
          return succeed('')
        }
        return fail(new RangeResetError('Range not satisfiable.'))
      }

      const resuming = Boolean(options.file && status === 206 && offset > 0)
      if (status !== 200 && !resuming) {
        const retryable = status === 408 || status === 429 || status >= 500
        const err = new Error(`Status ${status}`)
        return fail(retryable ? err : new NonRetryableSessionError(err.message))
      }

      const contentLength = Number(header('content-length')) || 0
      let base = 0
      let total = contentLength
      if (resuming) {
        const parsedTotal = parseContentRange(header('content-range'), offset)
        if (parsedTotal === null) return fail(new RangeResetError('Unexpected range response.'))
        base = offset
        total = parsedTotal || (contentLength ? offset + contentLength : 0)
      }

      const encoded = Boolean(header('content-encoding'))
      const expected = encoded ? 0 : contentLength
      if (base + expected > options.limit) {
        return fail(new NonRetryableSessionError('The download is too large.'))
      }

      if (options.file) {
        const flags = resuming ? 'a' : fresh ? 'wx' : 'w'
        out = createWriteStream(options.file, { flags })
        out.on('error', fail)
      }

      let received = 0
      response.on('data', (chunk: Buffer) => {
        if (settled || options.signal?.aborted) return
        alive()
        received += chunk.length
        const written = base + received
        if (written > options.limit) {
          return fail(new NonRetryableSessionError('The download is too large.'))
        }
        if (out) out.write(chunk)
        else text.push(chunk)
        options.progress?.(written, total)
      })
      response.on('error', (error: Error) => fail(error, true))
      response.on('aborted', () => fail(new Error('The connection was cut off.'), true))
      response.on('end', () => {
        if (settled) return
        if (expected > 0 && received !== expected) {
          return fail(new Error('The connection was cut off.'), true)
        }
        if (idle) clearTimeout(idle)
        idle = null
        if (out) {
          void finishStream(out).then(
            () => succeed(''),
            (error: Error) => fail(error),
          )
        } else {
          succeed(Buffer.concat(text).toString('utf8'))
        }
      })
    })
    if (options.signal?.aborted) return stop()
    options.signal?.addEventListener('abort', stop)
    alive()
    request.end()
  })
}
