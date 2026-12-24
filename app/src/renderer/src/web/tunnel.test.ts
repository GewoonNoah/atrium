import { describe, expect, it, vi } from 'vitest'
import { readLabel } from './account'
import { bodyStream } from './tunnel'

const piece = (n: number): Uint8Array<ArrayBuffer> => new Uint8Array(n).fill(7)

describe('the body of an answer', () => {
  it('says what was used only once the page has read it', async () => {
    const used = vi.fn()
    const body = bodyStream(used, () => undefined)
    for (let i = 0; i < 3; i += 1) body.push(piece(40 * 1024))
    await Promise.resolve()
    expect(used).not.toHaveBeenCalled()
    const reader = body.stream.getReader()
    await reader.read()
    await reader.read()
    expect(used.mock.calls).toEqual([[80 * 1024]])
  })

  it('gives everything, also what came before it ended', async () => {
    const body = bodyStream(
      () => undefined,
      () => undefined,
    )
    body.push(piece(3))
    const all = new Response(body.stream).arrayBuffer()
    body.push(piece(4))
    body.end()
    expect((await all).byteLength).toBe(7)
  })

  it('ends when there is nothing in it', async () => {
    const body = bodyStream(
      () => undefined,
      () => undefined,
    )
    body.end()
    expect(await new Response(body.stream).text()).toBe('')
  })

  it('passes on that the page stopped reading, and that the connection broke', async () => {
    const cancelled = vi.fn()
    await bodyStream(() => undefined, cancelled).stream.cancel()
    expect(cancelled).toHaveBeenCalledOnce()
    const body = bodyStream(() => undefined, cancelled)
    body.push(piece(3))
    body.fail(new Error('gone'))
    await expect(new Response(body.stream).text()).rejects.toThrow('gone')
  })
})

describe('the label of a computer', () => {
  it('is a name, or says more', () => {
    expect(readLabel('Desk')).toEqual({ name: 'Desk', alwaysOn: false })
    expect(readLabel('{odd}')).toEqual({ name: '{odd}', alwaysOn: false })
    expect(readLabel('{"id":"","name":"Server","always_on":true}')).toEqual({
      name: 'Server',
      alwaysOn: true,
    })
  })
})
