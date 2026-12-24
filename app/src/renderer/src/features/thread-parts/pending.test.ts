import { describe, expect, it } from 'vitest'
import { createArrival, createPending, type Line } from './pending'

describe('a press on something that is not here', () => {
  it('counts once, and not after it failed', () => {
    const pending = createPending()
    pending.press()
    expect(pending.take()).toBe(true)
    expect(pending.take()).toBe(false)
    pending.press()
    pending.drop()
    expect(pending.take()).toBe(false)
  })

  it('gives way to a later press in the same line', () => {
    const line: Line = {}
    const first = createPending(line)
    const second = createPending(line)
    first.press()
    second.press()
    expect(first.take()).toBe(false)
    expect(second.take()).toBe(true)
  })

  it('is forgotten when something else started in the meantime', () => {
    const line: Line = {}
    const pending = createPending(line)
    pending.press()
    line.latest = undefined
    expect(pending.take()).toBe(false)
  })
})

describe('a press on a card that makes way for its picture', () => {
  it('is done when the file is here, once', () => {
    const arrival = createArrival()
    arrival.press('m:0')
    expect(arrival.take('m:0', 'on_demand')).toBe(false)
    expect(arrival.take('m:0', 'queued')).toBe(false)
    expect(arrival.take('m:1', undefined)).toBe(false)
    expect(arrival.take('m:0', undefined)).toBe(true)
    expect(arrival.take('m:0', undefined)).toBe(false)
  })

  it('is forgotten when the file did not come', () => {
    const arrival = createArrival()
    arrival.press('m:0')
    arrival.take('m:0', 'queued')
    arrival.take('m:0', 'failed')
    expect(arrival.take('m:0', undefined)).toBe(false)
  })
})
