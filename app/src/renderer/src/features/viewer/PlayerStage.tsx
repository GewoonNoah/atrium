import { Music } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { StageError } from './StageError'

const SPEEDS = [1, 1.25, 1.5, 2]

interface Props {
  src: string
  name: string
  audio?: boolean
  onSave: () => void
}

/** A video or a sound, with a speed that stays while you browse. */
let lastSpeed = 0

export function PlayerStage({ src, name, audio = false, onSave }: Props) {
  const player = useRef<HTMLVideoElement & HTMLAudioElement>(null)
  const [speed, setSpeed] = useState(lastSpeed)
  const [failed, setFailed] = useState(false)
  const rate = SPEEDS[speed] ?? 1

  useEffect(() => {
    if (player.current) player.current.playbackRate = rate
  }, [rate, failed])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const p = player.current
      const target = event.target as HTMLElement
      // The controls and the buttons have their own meaning for these keys.
      if (!p || target === p || target.closest('button')) return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (event.key === ' ' || event.key === 'k') {
        event.preventDefault()
        if (p.paused) void p.play().catch(() => undefined)
        else p.pause()
      } else if (event.key === 'f' && !audio) {
        if (document.fullscreenElement) void document.exitFullscreen()
        else void p.requestFullscreen().catch(() => undefined)
      } else if (event.key === 'm') p.muted = !p.muted
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [audio])

  if (failed)
    return (
      <StageError
        text={audio ? 'This sound could not be played.' : 'This video could not be played.'}
        onRetry={() => setFailed(false)}
        onSave={onSave}
      />
    )
  const common = {
    ref: player,
    src,
    'aria-label': name,
    controls: true,
    autoPlay: true,
    onLoadedMetadata: () => {
      if (player.current) player.current.playbackRate = rate
    },
    onError: () => setFailed(true),
  }
  return (
    <div className="lightbox-stage">
      {audio ? (
        <div className="viewer-card">
          <span className="viewer-card-icon" aria-hidden="true">
            <Music size={32} />
          </span>
          <b>
            <bdi>{name}</bdi>
          </b>
          <audio {...common} />
        </div>
      ) : (
        <video {...common} playsInline />
      )}
      <div className="lightbox-zoom">
        <button
          type="button"
          className="zoom-level"
          aria-label={`Speed ${rate}x, change`}
          onClick={() => {
            lastSpeed = (speed + 1) % SPEEDS.length
            setSpeed(lastSpeed)
          }}
        >
          {rate}x
        </button>
      </div>
    </div>
  )
}
