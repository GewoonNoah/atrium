import { afterEach, expect, it, vi } from 'vitest'
import { createHttpClient } from './http'

afterEach(() => vi.unstubAllGlobals())

const client = () => createHttpClient({ baseUrl: 'http://127.0.0.1:1', token: 't', version: '1' })

it('only skips contacts when a search asks to', async () => {
  const sent: URL[] = []
  vi.stubGlobal('fetch', (url: string) => {
    sent.push(new URL(url))
    return Promise.resolve(Response.json({ chats: [], contacts: [], messages: [] }))
  })
  await client().search('morning')
  await client().search('morning', { contacts: false })
  expect(sent.map((url) => url.searchParams.get('contacts'))).toEqual([null, 'false'])
})

it('says in words of its own that the core does not answer', async () => {
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
  const error: unknown = await client()
    .labels()
    .catch((e: unknown) => e)
  // Sending a mail takes a TypeError as "it may have been sent".
  expect(error).toBeInstanceOf(TypeError)
  expect((error as Error).message).toBe('Atrium is starting again. Try once more in a moment.')
})

it('leaves a request that was called off alone', async () => {
  const off = new DOMException('Aborted', 'AbortError')
  vi.stubGlobal('fetch', () => Promise.reject(off))
  await expect(client().labels()).rejects.toBe(off)
})
