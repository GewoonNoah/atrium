import { Pause, Play, TextQuote } from 'lucide-react'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import type { Attachment, Message } from '@/api/types'
import { td } from '@/lib/i18n'
import { plainText } from '@/lib/richtext'
import { autoText, jobKey, makeText, useVoiceText } from '@/lib/voiceText'
import { useStore } from '@/store'
import { Foldable } from './Foldable'
import { clamp, formatDuration } from './format'
import { createPending, type Line } from './pending'
import { LateSpinner } from './Placeholder'
import { useSpeech } from '@/lib/helper'

const BARS = 44
const SPEEDS = [1, 1.5, 2]

/** Only one voice message plays at a time. */
let playing: HTMLAudioElement | null = null
/** Nor does one that was waited for cut off what was asked for after it. */
const waited: Line = {}

/** The voice message that comes right after this one: in the same message, or in the next. */
function voiceAfter(el: HTMLAudioElement): HTMLAudioElement | null {
  const row = el.closest('[data-message]')
  if (!row) return null
  const here = [...row.querySelectorAll<HTMLAudioElement>('audio[data-voice]')]
  const list = row.closest('.scroll') ?? document
  const rows = [...list.querySelectorAll('[data-message]')]
  return (
    here[here.indexOf(el) + 1] ??
    rows[rows.indexOf(row) + 1]?.querySelector<HTMLAudioElement>('audio[data-voice]') ??
    null
  )
}

/** Squeezes the loudness samples of the core (0 to 1024) into the bars that fit. */
export function barsOf(waveform: number[] | undefined): number[] {
  if (!waveform || waveform.length === 0) return []
  const count = BARS
  return Array.from({ length: count }, (_, i) => {
    const from = Math.floor((i * waveform.length) / count)
    const to = Math.max(from + 1, Math.floor(((i + 1) * waveform.length) / count))
    const part = waveform.slice(from, to)
    return clamp(Math.max(...part) / 1024, 0.08, 1)
  })
}

/** A recording that is not here yet, shown in the same shape. */
export interface Away {
  /** It is on its way. */
  coming: boolean
  /** It is nowhere anymore. */
  gone: boolean
  /** It did not come, with the reason in `note`. */
  failed: boolean
  note: string
  /** A press just failed, which is news to say out loud; the rest is only read. */
  alert?: boolean
  fetch: () => void
  retry?: () => void
}

interface Props {
  /** Empty while it is not here. */
  src: string
  away?: Away
  waveform?: number[]
  durationMs?: number
  label?: string
  /** The message it is in, when it can be turned into text. */
  message?: Message
  attachment?: Attachment
  /** Shows all of a long text, for a search hit. */
  open?: boolean
  /** A voice message, which the one before it can start. */
  voice?: boolean
}

export function VoicePlayer({
  src,
  away,
  waveform,
  durationMs,
  label = 'Voice message',
  message,
  attachment,
  open = false,
  voice = false,
}: Props) {
  const audio = useRef<HTMLAudioElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const [on, setOn] = useState(false)
  const [time, setTime] = useState(0)
  const [measured, setMeasured] = useState(0)
  const length = durationMs ? durationMs / 1000 : measured
  const [pressed, setPressed] = useState(false)
  const [pending] = useState(() => createPending(waited))
  const failed = away?.failed
  useEffect(() => {
    if (failed) pending.drop()
  }, [failed, pending])
  const [speed, setSpeed] = useState(0)
  const bars = useMemo(() => barsOf(waveform), [waveform])
  const progress = length > 0 ? clamp(time / length, 0, 1) : 0

  useEffect(
    () => () => {
      if (playing === audio.current) playing = null
    },
    [],
  )

  const start = (el: HTMLAudioElement, failure: () => void): void => {
    if (playing && playing !== el) playing.pause()
    playing = el
    el.playbackRate = SPEEDS[speed] ?? 1
    el.play().catch(failure)
  }

  const toggle = (): void => {
    if (away) {
      pending.press()
      setPressed(true)
      if (!away.coming) away.fetch()
      return
    }
    const el = audio.current
    if (!el) return
    if (el.paused) {
      start(el, () =>
        useStore.getState().showToast('Could not play this recording', { tone: 'error' }),
      )
    } else {
      el.pause()
    }
  }

  const seekTo = (fraction: number): void => {
    const el = audio.current
    if (!el || length <= 0) return
    el.currentTime = clamp(fraction, 0, 1) * length
    setTime(el.currentTime)
  }
  const seekAt = (event: PointerEvent<HTMLDivElement>): void => {
    const box = track.current?.getBoundingClientRect()
    if (box && box.width > 0) seekTo((event.clientX - box.left) / box.width)
  }

  const onKey = (event: KeyboardEvent): void => {
    const el = audio.current
    if (!el || length <= 0) return
    const step = { ArrowRight: 5, ArrowLeft: -5 }[event.key]
    if (step === undefined) return
    event.preventDefault()
    el.currentTime = clamp(el.currentTime + step, 0, length)
    setTime(el.currentTime)
  }

  const cycleSpeed = (): void => {
    const next = (speed + 1) % SPEEDS.length
    setSpeed(next)
    if (audio.current) audio.current.playbackRate = SPEEDS[next] ?? 1
  }

  const text = useText(message, attachment, open)
  const shown = on || time > 0 ? time : length

  const loading = !!away?.coming && pressed

  return (
    <div className="voice">
      {!away && (
        <audio
          ref={audio}
          src={src}
          preload="metadata"
          data-voice={voice || undefined}
          onPlay={(e) => {
            playing = e.currentTarget
            waited.latest = undefined
            setOn(true)
          }}
          onRateChange={(e) => setSpeed(Math.max(0, SPEEDS.indexOf(e.currentTarget.playbackRate)))}
          onPause={() => setOn(false)}
          onEnded={() => {
            setOn(false)
            setTime(0)
            const el = audio.current
            if (!el) return
            el.currentTime = 0
            const next = voice && useStore.getState().prefs.playNextVoice ? voiceAfter(el) : null
            if (!next) return
            next.playbackRate = el.playbackRate
            next.play().catch(() => undefined) // the user can still press play
          }}
          onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration
            if (Number.isFinite(d) && d > 0) setMeasured(d)
            // Pressed before it was here. A phone browser may refuse: then a second press plays it.
            if (pending.take()) start(e.currentTarget, () => undefined)
          }}
        />
      )}
      <div className="voice-row">
        <button
          type="button"
          className="voice-play"
          aria-label={on ? `Pause ${label.toLowerCase()}` : `Play ${label.toLowerCase()}`}
          aria-busy={loading || undefined}
          disabled={away?.gone}
          onClick={toggle}
        >
          {loading ? (
            <LateSpinner />
          ) : on ? (
            <Pause size={16} fill="currentColor" />
          ) : (
            <Play size={16} fill="currentColor" />
          )}
        </button>
        <div
          ref={track}
          className={`voice-track ${bars.length === 0 ? 'plain' : ''}`}
          // Nothing to seek in yet.
          role={away ? undefined : 'slider'}
          tabIndex={away ? undefined : 0}
          aria-hidden={away ? true : undefined}
          aria-label="Seek"
          aria-valuemin={0}
          aria-valuemax={Math.round(length)}
          aria-valuenow={Math.round(time)}
          aria-valuetext={`${formatDuration(time * 1000)} of ${formatDuration(length * 1000)}`}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            seekAt(e)
          }}
          onPointerMove={(e) => e.buttons === 1 && seekAt(e)}
          onKeyDown={onKey}
        >
          {bars.length > 0 ? (
            bars.map((h, i) => (
              <i
                key={i}
                className={i / bars.length < progress ? 'played' : undefined}
                style={{ height: `${Math.round(h * 100)}%` }}
              />
            ))
          ) : (
            <span className="voice-line">
              <span style={{ width: `${progress * 100}%` }} />
            </span>
          )}
        </div>
        <span className="voice-time">{away && !shown ? '' : formatDuration(shown * 1000)}</span>
        <button
          type="button"
          className="voice-speed"
          aria-label={`Speed ${SPEEDS[speed]}x, change`}
          onClick={cycleSpeed}
        >
          {SPEEDS[speed]}x
        </button>
        {text.button}
      </div>
      {away && (away.note || away.retry) && (
        <p className="voice-why">
          {away.note && <span role={away.alert ? 'alert' : undefined}>{away.note}</span>}
          {away.retry && (
            <button type="button" className="voice-again" onClick={away.retry}>
              Try again
            </button>
          )}
        </p>
      )}
      {text.shown}
    </div>
  )
}

/** What is said in a voice message: the button that asks for it, and the text under the player. */
function useText(
  message: Message | undefined,
  a: Attachment | undefined,
  open: boolean,
): { button: ReactNode; shown: ReactNode } {
  const [hidden, setHidden] = useState(false)
  const job = useVoiceText((s) => (message && a ? s.jobs[jobKey(message, a)] : undefined))
  const here = useVoiceText((s) => s.model.status === 'ready')
  const service = useSpeech(!!message)
  const said = a?.transcript ?? (job?.state === 'done' ? job.text : undefined)

  useEffect(() => {
    // One that came in while Atrium was closed.
    if (message && here) autoText(message)
  }, [message, here])

  if (!message || !a) return { button: null, shown: null }
  const has = said !== undefined
  const busy = !has && job?.state === 'busy' ? job : null
  const press = (): void => {
    if (has) return setHidden(!hidden)
    if (here || service) return void makeText(message, a)
    const { showToast, openSettings } = useStore.getState()
    showToast('Voice messages as text need a speech model first', {
      action: { label: 'Set up', run: () => openSettings('extras') },
    })
  }
  const visible = has && !hidden
  const button = (has || here || service || !!window.atrium) && (
    <button
      type="button"
      className="voice-speed"
      aria-label={visible ? 'Hide text' : has ? 'Show text' : 'Turn into text'}
      aria-expanded={has ? visible : undefined}
      title={visible ? 'Hide text' : has ? 'Show text' : 'Turn into text'}
      disabled={!!busy && !busy.queued}
      onClick={press}
    >
      <TextQuote size={14} />
    </button>
  )
  let shown: ReactNode = null
  if (busy?.text) {
    shown = (
      <div className="voice-text" aria-busy="true">
        <Foldable id={jobKey(message, a)} text={busy.text} open={open}>
          {busy.text} …
        </Foldable>
      </div>
    )
  } else if (busy) shown = <p className="voice-text busy">Listening…</p>
  else if (visible && !said) shown = <p className="voice-text busy">No speech found.</p>
  else if (visible) {
    shown = (
      <div className="voice-text">
        <Foldable id={jobKey(message, a)} text={said} open={open}>
          {plainText(said)}
        </Foldable>
      </div>
    )
  } else if (!has && job?.state === 'error') {
    shown = (
      <p className="voice-text error" role="alert">
        {td(job.error)}
      </p>
    )
  }
  return { button, shown }
}
