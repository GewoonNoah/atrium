import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { endOf, record, toWaveform } from './recorder'

describe('record', () => {
  const stop = vi.fn()
  const close = vi.fn(async () => undefined)
  const start = vi.fn()
  let supported = true
  let sound = 0

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    supported = true
    sound = 0
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) },
    })
    vi.stubGlobal(
      'AudioContext',
      class {
        close = close
        createAnalyser = (): object => ({
          fftSize: 0,
          getFloatTimeDomainData: (into: Float32Array) => into.fill(sound),
        })
        createMediaStreamSource = (): object => ({ connect: () => undefined })
      },
    )
    vi.stubGlobal(
      'MediaRecorder',
      class {
        start = start
        constructor() {
          if (!supported) throw new DOMException('No WebM here', 'NotSupportedError')
        }
      },
    )
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('lets go of the microphone when the chat was left before it was allowed', async () => {
    expect(await record(() => false, vi.fn())).toBeNull()
    expect(stop).toHaveBeenCalledTimes(1)
    expect(start).not.toHaveBeenCalled()
  })

  it('keeps it while it records', async () => {
    const onLevel = vi.fn()
    const session = await record(() => true, onLevel)
    expect(start).toHaveBeenCalledTimes(1)
    expect(stop).not.toHaveBeenCalled()
    vi.advanceTimersByTime(80)
    expect(onLevel).toHaveBeenCalledWith(80, [0], false)
    clearInterval(session?.timer)
  })

  it('says it when nothing at all is heard, until something is', async () => {
    const onLevel = vi.fn()
    const silent = (): unknown => onLevel.mock.lastCall?.[2]
    // The noise of a plug without a microphone.
    sound = 0.00005
    const session = await record(() => true, onLevel)
    vi.advanceTimersByTime(1920)
    expect(silent()).toBe(false)
    vi.advanceTimersByTime(80)
    expect(silent()).toBe(true)
    sound = 0.003
    vi.advanceTimersByTime(80)
    expect(silent()).toBe(false)
    // A pause after that is only a pause.
    sound = 0
    vi.advanceTimersByTime(8000)
    expect(silent()).toBe(false)
    clearInterval(session?.timer)
  })

  it('lets go of it when this browser cannot record', async () => {
    supported = false
    await expect(record(() => true, vi.fn())).rejects.toThrow('No WebM here')
    expect(stop).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('endOf', () => {
  it('does not wait for a recorder that stopped by itself', async () => {
    const stop = vi.fn()
    await endOf({ state: 'inactive', stop } as unknown as MediaRecorder)
    expect(stop).not.toHaveBeenCalled()
  })

  it('waits for the last piece of one that runs', async () => {
    const recorder = { state: 'recording', onstop: null as (() => void) | null, stop: vi.fn() }
    const done = vi.fn()
    const ending = endOf(recorder as unknown as MediaRecorder).then(done)
    await Promise.resolve()
    expect(recorder.stop).toHaveBeenCalledTimes(1)
    expect(done).not.toHaveBeenCalled()
    recorder.onstop?.()
    await ending
    expect(done).toHaveBeenCalledTimes(1)
  })
})

describe('toWaveform', () => {
  it('returns nothing for nothing', () => {
    expect(toWaveform([])).toEqual([])
  })

  it('scales to 0..1024 against the loudest bar', () => {
    expect(toWaveform([0.5, 1, 0.25])).toEqual([512, 1024, 256])
  })

  it('keeps one bar per sample when there are few', () => {
    expect(toWaveform([0.2])).toHaveLength(1)
    expect(toWaveform(Array(10).fill(0.3))).toHaveLength(10)
  })

  it('never returns more than 48 bars, and the peak survives squeezing', () => {
    const levels = Array.from({ length: 1000 }, (_, i) => (i === 500 ? 1 : 0.1))
    const bars = toWaveform(levels)
    expect(bars).toHaveLength(48)
    expect(Math.max(...bars)).toBe(1024)
    expect(Math.min(...bars)).toBeGreaterThan(0)
  })

  it('respects another bar count', () => {
    expect(toWaveform(Array(100).fill(1), 10)).toEqual(Array(10).fill(1024))
  })

  it('does not blow silence up to full height', () => {
    expect(toWaveform([0, 0, 0, 0])).toEqual([0, 0, 0, 0])
    // A very quiet recording stays quiet: the floor for the peak is 0.05.
    expect(Math.max(...toWaveform([0.01, 0.02]))).toBeLessThan(500)
  })

  it('covers every sample exactly once when squeezing', () => {
    const levels = Array.from({ length: 49 }, (_, i) => (i + 1) / 49)
    const bars = toWaveform(levels)
    expect(bars).toHaveLength(48)
    expect(bars.at(-1)).toBe(1024)
    expect([...bars].sort((a, b) => a - b)).toEqual(bars)
  })
})
