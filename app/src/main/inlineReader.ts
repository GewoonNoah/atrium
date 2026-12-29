import { randomUUID } from 'node:crypto'
import { net } from 'electron'
import { READER_ORIGIN } from '../shared/csp'
import type { CoreConnection } from '../shared/ipc'
import { kindOf } from '../shared/office/page'
import { renderDocument } from './office/render'
import { checkFiles } from './saveMedia'
import { bareCoreMediaUrl, isCoreMailFileUrl, isCoreMediaUrl } from './util/urls'

const MAX_OFFICE = 60 * 1024 * 1024
/** Pages kept for the viewer: enough to walk back and forth through a few documents. */
const KEEP = 8

const pages = new Map<string, string>()

/**
 * Makes a page without scripts of a Word, Excel, csv or text file of a chat or a mail, for a frame
 * inside the viewer, and gives its address. The frame has an origin of its own, so it cannot reach
 * Atrium. A PDF is drawn by the viewer itself.
 */
export async function showFile(file: unknown, core: CoreConnection | null): Promise<string> {
  const [item] = checkFiles(
    [file],
    core,
    (url, base) => isCoreMediaUrl(url, base) || isCoreMailFileUrl(url, base),
  )
  const kind = item && kindOf(item.name)
  if (!kind || !core) throw new Error('Atrium cannot show this file.')
  const response = await load(bareCoreMediaUrl(item.url), core.token)
  const size = Number(response.headers.get('content-length') ?? 0)
  if (size > MAX_OFFICE) {
    await response.body?.cancel()
    throw new Error('This file is too large to show here.')
  }
  const data = Buffer.from(await response.arrayBuffer())
  let html = await renderDocument(kind, data, item.name)
  // A link opens in the browser. A sheet only has links to its own tabs.
  if (kind === 'word') html = html.replace('<title>', '<base target="_blank"><title>')
  const id = randomUUID()
  pages.set(id, html)
  for (const old of pages.keys()) {
    if (pages.size <= KEEP) break
    pages.delete(old)
  }
  return `${READER_ORIGIN}/${id}/${encodeURIComponent(item.name)}`
}

async function load(url: string, token: string): Promise<Response> {
  const response = await net.fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: 'manual',
  })
  if (response.status !== 200) throw new Error('Atrium could not read this file.')
  return response
}

/** Answers a frame of the viewer. */
export function serveReader(pathname: string): Response {
  const html = pages.get(pathname.split('/')[1] ?? '')
  if (html === undefined) return new Response('Not found', { status: 404 })
  return new Response(html, {
    headers: {
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Content-Type': 'text/html; charset=utf-8',
    },
  })
}
