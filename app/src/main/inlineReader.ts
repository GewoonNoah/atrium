import { randomUUID } from 'node:crypto'
import { app, net } from 'electron'
import { READER_ORIGIN } from '../shared/csp'
import type { CoreConnection } from '../shared/ipc'
import { locale } from './lang'
import { documentPage, kindOf } from '../shared/office/page'
import { checkFiles } from './saveMedia'
import { bareCoreMediaUrl } from './util/urls'
import { readZip } from './util/zip'

const MAX_OFFICE = 60 * 1024 * 1024
/** Pages kept for the viewer: enough to walk back and forth through a few documents. */
const KEEP = 8

type Page = { html: string } | { pdf: string; token: string }
const pages = new Map<string, Page>()

/**
 * Prepares a document of a chat for a frame inside the viewer and gives its address. A PDF is
 * passed on from the core and gets the reader that is in Chromium; Word, Excel, csv and text
 * become a page without scripts. The frame has an origin of its own, so it cannot reach Atrium.
 */
export async function showFile(file: unknown, core: CoreConnection | null): Promise<string> {
  const [item] = checkFiles([file], core)
  if (!item || !core) throw new Error('Atrium cannot show this file.')
  const url = bareCoreMediaUrl(item.url)
  const kind = kindOf(item.name)
  let page: Page
  if (kind) {
    const response = await load(url, core.token)
    const size = Number(response.headers.get('content-length') ?? 0)
    if (size > MAX_OFFICE) {
      await response.body?.cancel()
      throw new Error('This file is too large to show here.')
    }
    const data = Buffer.from(await response.arrayBuffer())
    let html = documentPage(kind, data, item.name, locale() ?? app.getLocale(), readZip)
    // A link opens in the browser. A sheet only has links to its own tabs.
    if (kind === 'word') html = html.replace('<title>', '<base target="_blank"><title>')
    page = { html }
  } else {
    page = { pdf: url, token: core.token }
  }
  const id = randomUUID()
  pages.set(id, page)
  for (const old of pages.keys()) {
    if (pages.size <= KEEP) break
    pages.delete(old)
  }
  // The PDF reader shows the last part as the name, and saves under it.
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
export async function serveReader(pathname: string): Promise<Response> {
  const page = pages.get(pathname.split('/')[1] ?? '')
  if (!page) return new Response('Not found', { status: 404 })
  const headers = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' }
  if ('html' in page) {
    return new Response(page.html, {
      headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' },
    })
  }
  try {
    const { body } = await load(page.pdf, page.token)
    return new Response(body, { headers: { ...headers, 'Content-Type': 'application/pdf' } })
  } catch {
    return new Response('Not found', { status: 404 })
  }
}
