import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isModelUrl } from '../speech/model'
import {
  DirectFallbackError,
  downloadDirect,
  isAlreadyComplete,
  parseContentRange,
} from './directDownload'

async function withServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  try {
    await run(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe('directDownload', () => {
  const dirs: string[] = []
  const makeDir = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), 'atrium-dl-'))
    dirs.push(dir)
    return dir
  }

  afterEach(async () => {
    while (dirs.length) {
      await rm(dirs.pop()!, { recursive: true, force: true })
    }
  })

  it('follows relative and absolute redirects and enforces allowUrl on every hop', async () => {
    const dir = await makeDir()
    const payload = Buffer.from('hello world from redirect')
    await withServer(
      (req, res) => {
        if (req.url === '/start') {
          res.writeHead(307, { Location: '/hop' })
          res.end()
        } else if (req.url === '/hop') {
          res.writeHead(200, { 'Content-Length': String(payload.length) })
          res.end(payload)
        } else if (req.url === '/evil') {
          res.writeHead(302, { Location: 'https://evil.example/file' })
          res.end()
        }
      },
      async (base) => {
        const allow = (u: string): boolean => u.startsWith(base)
        const file = join(dir, 'ok.bin')
        await downloadDirect(`${base}/start`, {
          file,
          limit: payload.length,
          userAgent: 'Atrium/test',
          allowUrl: allow,
        })
        expect(await readFile(file)).toEqual(payload)

        await expect(
          downloadDirect(`${base}/evil`, {
            file: join(dir, 'evil.bin'),
            limit: payload.length,
            userAgent: 'Atrium/test',
            allowUrl: allow,
          }),
        ).rejects.toThrow(/not allowed/)
      },
    )
  })

  it('resumes with Range after a mid-stream cut-off', async () => {
    const dir = await makeDir()
    const payload = Buffer.alloc(64 * 1024, 0x41)
    for (let i = 0; i < payload.length; i++) payload[i] = i & 0xff
    const ranges: (string | undefined)[] = []
    let calls = 0

    await withServer(
      (req, res) => {
        calls += 1
        ranges.push(req.headers.range)
        if (calls === 1) {
          res.writeHead(200, { 'Content-Length': String(payload.length) })
          res.write(payload.subarray(0, 20_000), () => setTimeout(() => res.destroy(), 20))
          return
        }
        const match = /^bytes=(\d+)-$/.exec(req.headers.range ?? '')
        const start = match ? Number(match[1]) : 0
        const slice = payload.subarray(start)
        res.writeHead(206, {
          'Content-Length': String(slice.length),
          'Content-Range': `bytes ${start}-${payload.length - 1}/${payload.length}`,
        })
        res.end(slice)
      },
      async (base) => {
        const file = join(dir, 'resumed.bin')
        const seen: number[] = []
        await downloadDirect(`${base}/model`, {
          file,
          limit: payload.length,
          userAgent: 'Atrium/test',
          allowUrl: () => true,
          retryDelayMs: 10,
          progress: (bytes) => seen.push(bytes),
        })
        expect(calls).toBe(2)
        expect(ranges).toEqual([undefined, 'bytes=20000-'])
        expect(await readFile(file)).toEqual(payload)
        expect(seen.at(-1)).toBe(payload.length)
      },
    )
  })

  it('retries after a stall timeout and succeeds on the next attempt', async () => {
    const dir = await makeDir()
    const payload = Buffer.from('recovered after stall')
    let calls = 0

    await withServer(
      (_req, res) => {
        calls += 1
        if (calls === 1) {
          // Never send headers: simulate an unresponsive CDN node.
          return
        }
        res.writeHead(200, { 'Content-Length': String(payload.length) })
        res.end(payload)
      },
      async (base) => {
        const file = join(dir, 'stall.bin')
        await downloadDirect(`${base}/file`, {
          file,
          limit: payload.length,
          userAgent: 'Atrium/test',
          allowUrl: () => true,
          idleMs: 100,
          retryDelayMs: 10,
        })
        expect(calls).toBe(2)
        expect(await readFile(file)).toEqual(payload)
      },
    )
  })

  it('restarts cleanly from byte 0 when the server ignores Range and returns 200', async () => {
    const dir = await makeDir()
    const payload = Buffer.from('0123456789abcdef'.repeat(200))
    let calls = 0

    await withServer(
      (_req, res) => {
        calls += 1
        res.writeHead(200, { 'Content-Length': String(payload.length) })
        if (calls === 1) {
          res.write(payload.subarray(0, 100), () => setTimeout(() => res.destroy(), 20))
          return
        }
        res.end(payload)
      },
      async (base) => {
        const file = join(dir, 'restart.bin')
        await downloadDirect(`${base}/file`, {
          file,
          limit: payload.length,
          userAgent: 'Atrium/test',
          allowUrl: () => true,
          retryDelayMs: 10,
        })
        expect(calls).toBe(2)
        expect(await readFile(file)).toEqual(payload)
      },
    )
  })

  it('falls back when a redirect needs a proxy and fails fast on 404 or oversize files', async () => {
    const dir = await makeDir()
    let calls404 = 0
    await withServer(
      (req, res) => {
        if (req.url === '/redirect') {
          res.writeHead(302, { Location: '/proxied' })
          res.end()
        } else if (req.url === '/missing') {
          calls404 += 1
          res.writeHead(404)
          res.end()
        } else if (req.url === '/big') {
          res.writeHead(200, { 'Content-Length': '100' })
          res.end(Buffer.alloc(100))
        }
      },
      async (base) => {
        await expect(
          downloadDirect(`${base}/redirect`, {
            file: join(dir, 'p.bin'),
            limit: 100,
            userAgent: 'Atrium/test',
            allowUrl: () => true,
            isDirect: async (u) => !u.endsWith('/proxied'),
          }),
        ).rejects.toBeInstanceOf(DirectFallbackError)

        await expect(
          downloadDirect(`${base}/missing`, {
            file: join(dir, 'm.bin'),
            limit: 100,
            userAgent: 'Atrium/test',
            allowUrl: () => true,
            retryDelayMs: 10,
          }),
        ).rejects.toThrow(/Status 404/)
        expect(calls404).toBe(1)

        await expect(
          downloadDirect(`${base}/big`, {
            file: join(dir, 'b.bin'),
            limit: 50,
            userAgent: 'Atrium/test',
            allowUrl: () => true,
          }),
        ).rejects.toThrow(/too large/)
      },
    )
  })

  it('resumes a pre-existing partial file when resume is set, including 416 already-complete', async () => {
    const dir = await makeDir()
    const payload = Buffer.from('abcdefghijklmnopqrstuvwxyz0123456789'.repeat(100))
    const seenRanges: (string | undefined)[] = []

    await withServer(
      (req, res) => {
        seenRanges.push(req.headers.range)
        const match = /^bytes=(\d+)-$/.exec(req.headers.range ?? '')
        const start = match ? Number(match[1]) : 0
        if (start >= payload.length) {
          res.writeHead(416, { 'Content-Range': `bytes */${payload.length}` })
          res.end()
          return
        }
        const slice = payload.subarray(start)
        res.writeHead(206, {
          'Content-Length': String(slice.length),
          'Content-Range': `bytes ${start}-${payload.length - 1}/${payload.length}`,
        })
        res.end(slice)
      },
      async (base) => {
        const partial = join(dir, 'partial.bin')
        await writeFile(partial, payload.subarray(0, 1000))
        await downloadDirect(`${base}/file`, {
          file: partial,
          limit: payload.length,
          userAgent: 'Atrium/test',
          allowUrl: () => true,
          resume: true,
        })
        expect(await readFile(partial)).toEqual(payload)

        const complete = join(dir, 'complete.bin')
        await writeFile(complete, payload)
        await downloadDirect(`${base}/file`, {
          file: complete,
          limit: payload.length,
          userAgent: 'Atrium/test',
          allowUrl: () => true,
          resume: true,
        })
        expect(await readFile(complete)).toEqual(payload)
        expect(seenRanges).toEqual(['bytes=1000-', `bytes=${payload.length}-`])
      },
    )
  })

  it('stops promptly when aborted', async () => {
    const dir = await makeDir()
    const controller = new AbortController()
    await withServer(
      (_req, res) => {
        res.writeHead(200, { 'Content-Length': '10000' })
        res.write('partial')
        setTimeout(() => controller.abort(), 30)
      },
      async (base) => {
        await expect(
          downloadDirect(`${base}/slow`, {
            file: join(dir, 'abort.bin'),
            limit: 10_000,
            userAgent: 'Atrium/test',
            allowUrl: () => true,
            signal: controller.signal,
          }),
        ).rejects.toThrow(/stopped/)
      },
    )
  })
})

describe('range helpers and model URLs', () => {
  it('parses Content-Range headers strictly', () => {
    expect(parseContentRange('bytes 100-199/500', 100)).toBe(500)
    expect(parseContentRange('bytes 100-199/*', 100)).toBe(0)
    expect(parseContentRange('bytes 0-199/500', 100)).toBeNull()
    expect(parseContentRange(undefined, 100)).toBeNull()
    expect(isAlreadyComplete('bytes */500', 500)).toBe(true)
    expect(isAlreadyComplete('bytes */500', 400)).toBe(false)
  })

  it('allows Hugging Face and its storage hosts over https only', () => {
    expect(isModelUrl('https://huggingface.co/istupakov/parakeet/resolve/abc/vocab.txt')).toBe(true)
    expect(isModelUrl('https://us.aws.cdn.hf.co/xet-bridge-us/abc')).toBe(true)
    expect(isModelUrl('https://cdn-lfs.huggingface.co/repos/abc')).toBe(true)
    expect(isModelUrl('http://huggingface.co/a')).toBe(false)
    expect(isModelUrl('https://huggingface.co.evil.example/a')).toBe(false)
    expect(isModelUrl('https://hf.co.evil.example/a')).toBe(false)
  })
})
