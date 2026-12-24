import { useState } from 'react'
import { getClient } from '@/api/session'
import type { Attachment } from '@/api/types'
import { useAppear } from './Placeholder'
import { srcOf } from './save'

/** The core takes a poster of at most 1 MB and scales it itself. */
const POSTER_WIDTH = 1280
const POSTER_BYTES = 1_000_000

/** Videos whose first frame was sent: once is enough, however often they are on screen. */
const sent = new Set<string>()

/** Keeps the frame a <video> shows as the poster of its file, so it is not loaded again for that. */
export function sendFrame(video: HTMLVideoElement, id: string): void {
  // 2 is HAVE_CURRENT_DATA: before that there is no picture to draw. While it seeks, the picture
  // is still the one before, often black, and a poster is only sent once.
  if (sent.has(id) || video.readyState < 2 || video.seeking || !video.videoWidth) return
  sent.add(id)
  const scale = Math.min(1, POSTER_WIDTH / video.videoWidth)
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(video.videoWidth * scale)
  canvas.height = Math.round(video.videoHeight * scale)
  try {
    canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height)
    canvas.toBlob(
      (jpeg) => {
        if (!jpeg || jpeg.size > POSTER_BYTES) return
        // Without it the next time draws the frame again, which is all that goes wrong.
        getClient()
          .setPoster(id, jpeg)
          .catch(() => undefined)
      },
      'image/jpeg',
      0.8,
    )
  } catch {
    // A video that this page may not read: it still shows, there is only no poster.
  }
}

interface Props {
  attachment: Attachment
  /** The width it is shown at, in CSS pixels. */
  width: number
  className?: string
  /** Neither the poster nor the video could be loaded. */
  onError?: () => void
}

/**
 * The still picture of a video: the stored poster, and else the first frame of the video itself,
 * which is then stored.
 */
export function VideoPoster(props: Props) {
  return <Still key={props.attachment.url} {...props} />
}

/** 'plain' is a video this page may look at but not read, such as one that is still being sent. */
type Step = 'poster' | 'frame' | 'plain'

function Still({ attachment: a, width, className, onError }: Props) {
  const local = /^(blob|data):/.test(a.url)
  const [step, setStep] = useState<Step>(local || !a.id ? 'plain' : 'poster')
  const appear = useAppear(`poster:${a.id}`)
  if (step === 'poster') {
    return (
      <img
        className={[className, appear.className].filter(Boolean).join(' ') || undefined}
        src={srcOf(a, width)}
        alt=""
        loading="lazy"
        draggable={false}
        onLoad={appear.onLoad}
        onError={() => setStep('frame')}
      />
    )
  }
  const grab =
    step === 'frame'
      ? (e: { currentTarget: HTMLVideoElement }): void => sendFrame(e.currentTarget, a.id)
      : undefined
  return (
    <video
      key={step}
      className={className}
      // Before src: a video that was asked for without it cannot be drawn.
      crossOrigin={step === 'frame' ? 'anonymous' : undefined}
      src={`${srcOf(a)}#t=0.1`}
      preload="metadata"
      muted
      playsInline
      onLoadedData={grab}
      onSeeked={grab}
      onError={() => (step === 'frame' ? setStep('plain') : onError?.())}
    />
  )
}
