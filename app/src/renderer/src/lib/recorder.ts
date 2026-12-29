import { useCallback, useEffect, useRef, useState } from 'react'
import { openMic } from './micChoice'

export interface Recording {
  file: File
  durationMs: number
  waveform: number[]
}

const BARS = 48
const SAMPLE_MS = 80
/** A microphone that works is louder than this, also in a quiet room. An empty plug is not. */
const HEARD = 0.002
/** How long nothing at all is heard before Atrium says so. */
const SILENT_MS = 2000

/** Squeezes any number of loudness samples into the bars a voice message shows. */
export function toWaveform(levels: number[], bars = BARS): number[] {
  if (levels.length === 0) return []
  const peak = Math.max(...levels, 0.05)
  return Array.from({ length: Math.min(bars, levels.length) }, (_, i) => {
    const count = Math.min(bars, levels.length)
    const part = levels.slice(
      Math.floor((i * levels.length) / count),
      Math.max(Math.floor(((i + 1) * levels.length) / count), 1),
    )
    return Math.round((Math.max(...part, 0) / peak) * 1024)
  })
}

interface Session {
  recorder: MediaRecorder
  stream: MediaStream
  audio: AudioContext
  chunks: Blob[]
  levels: number[]
  timer: ReturnType<typeof setInterval>
  startedAt: number
  ended?: Promise<void>
}

/**
 * Asks for the microphone and records. Null when it is no longer wanted once somebody allowed it:
 * the chat can be another one by then.
 */
export async function record(
  wanted: () => boolean,
  onLevel: (elapsed: number, levels: number[], silent: boolean) => void,
): Promise<Session | null> {
  const stream = await openMic({
    echoCancellation: true,
    noiseSuppression: true,
    channelCount: 1,
  })
  const letGo = (): void => stream.getTracks().forEach((t) => t.stop())
  if (!wanted()) {
    letGo()
    return null
  }
  let audio: AudioContext | undefined
  try {
    audio = new AudioContext()
    const analyser = audio.createAnalyser()
    analyser.fftSize = 1024
    audio.createMediaStreamSource(stream).connect(analyser)
    const samples = new Float32Array(analyser.fftSize)
    const recorder = new MediaRecorder(stream, {
      mimeType: 'audio/webm;codecs=opus',
      audioBitsPerSecond: 32_000,
    })
    const chunks: Blob[] = []
    const levels: number[] = []
    recorder.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data)
    recorder.start()
    const startedAt = Date.now()
    let heard = false
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(samples)
      let sum = 0
      for (const v of samples) sum += v * v
      const level = Math.min(1, Math.sqrt(sum / samples.length) * 4)
      levels.push(level)
      heard ||= level > HEARD
      const elapsed = Date.now() - startedAt
      onLevel(elapsed, levels.slice(-BARS), !heard && elapsed >= SILENT_MS)
    }, SAMPLE_MS)
    return { recorder, stream, audio, chunks, levels, timer, startedAt }
  } catch (error) {
    // Such as a browser that cannot make this kind of file: the microphone must not stay on.
    letGo()
    void audio?.close()
    throw error
  }
}

/** Stops a recorder. One that stopped by itself, as when the microphone is gone, says no more. */
export function endOf(recorder: MediaRecorder): Promise<void> {
  return new Promise((resolve) => {
    if (recorder.state === 'inactive') return resolve()
    recorder.onstop = () => resolve()
    recorder.stop()
  })
}

export interface Recorder {
  active: boolean
  elapsed: number
  levels: number[]
  /** Nothing at all was heard so far: probably the wrong microphone. */
  silent: boolean
  start: () => Promise<void>
  /** Begins again, with the microphone that is chosen now. */
  restart: () => Promise<void>
  /** Ends the recording; null when nothing useful was recorded. */
  stop: () => Promise<Recording | null>
  cancel: () => void
}

export function useRecorder(): Recorder {
  const session = useRef<Session | null>(null)
  /** The question for the microphone that is open. */
  const asking = useRef<object | null>(null)
  const [state, setState] = useState<{
    elapsed: number
    levels: number[]
    silent: boolean
  } | null>(null)

  const release = useCallback(() => {
    const s = session.current
    session.current = null
    setState(null)
    if (!s) return
    clearInterval(s.timer)
    s.stream.getTracks().forEach((t) => t.stop())
    void s.audio.close()
  }, [])

  const cancel = useCallback(() => {
    asking.current = null
    const s = session.current
    if (s && s.recorder.state !== 'inactive') {
      s.recorder.onstop = null
      s.recorder.stop()
    }
    release()
  }, [release])

  useEffect(() => cancel, [cancel])

  const start = useCallback(async () => {
    if (session.current || asking.current) return
    const own = (asking.current = {})
    try {
      const wanted = (): boolean => asking.current === own
      const s = await record(wanted, (elapsed, levels, silent) =>
        setState({ elapsed, levels, silent }),
      )
      if (!s) return
      session.current = s
      setState({ elapsed: 0, levels: [], silent: false })
    } finally {
      if (asking.current === own) asking.current = null
    }
  }, [])

  const restart = useCallback(() => {
    cancel()
    return start()
  }, [cancel, start])

  const stop = useCallback(async () => {
    const s = session.current
    if (!s) return null
    const durationMs = Date.now() - s.startedAt
    await (s.ended ??= endOf(s.recorder))
    release()
    if (durationMs < 500 || s.chunks.length === 0) return null
    const file = new File(s.chunks, 'voice-message.webm', { type: 'audio/webm' })
    return { file, durationMs, waveform: toWaveform(s.levels) }
  }, [release])

  return {
    active: state !== null,
    elapsed: state?.elapsed ?? 0,
    levels: state?.levels ?? [],
    silent: state?.silent ?? false,
    start,
    restart,
    stop,
    cancel,
  }
}
