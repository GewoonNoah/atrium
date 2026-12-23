import { extname, join, normalize, sep } from 'node:path'
import { readFile } from 'node:fs/promises'
import { protocol } from 'electron'
import { buildCsp } from '../shared/csp'

export const APP_ORIGIN = 'atrium://app'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
}

/** Must run before the app is ready. Gives the renderer a real origin, which file:// lacks. */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'atrium',
      // codeCache keeps the compiled scripts between starts, as a browser does for http.
      privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true },
    },
  ])
}

/** Resolves a request path inside `root`, or null when it would leave it. */
export function resolveAsset(root: string, pathname: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (decoded.includes('\0')) return null
  const base = normalize(root)
  const file = normalize(join(base, decoded === '/' ? 'index.html' : decoded))
  return file.startsWith(base.endsWith(sep) ? base : base + sep) ? file : null
}

/** Serves the built renderer from `root` on atrium://app, and documents on atrium://reader. */
export function serveApp(root: string, reader: (pathname: string) => Promise<Response>): void {
  protocol.handle('atrium', async (request) => {
    const url = new URL(request.url)
    if (url.host === 'reader') return reader(url.pathname)
    const file = url.host === 'app' ? resolveAsset(root, url.pathname) : null
    if (!file) return new Response('Not found', { status: 404 })
    try {
      return new Response(new Uint8Array(await readFile(file)), {
        headers: {
          'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
          'Content-Security-Policy': buildCsp(false),
          'X-Content-Type-Options': 'nosniff',
        },
      })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
}
