import { Copy, Download, Pause, Play, RotateCcw, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { YearStats, YearStory } from '@/api/types'
import { downloadBlob, fileName } from '@/lib/files'
import { trapTab } from '@/lib/focusTrap'
import { t } from '@/lib/i18n'
import { useStore } from '@/store'
import { drawCard } from './card'
import { slidesOf } from './slides'

const still = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches

interface Props {
  stats: YearStats
  /** What stands out in the year; null when the computer cannot tell it. */
  story: YearStory | null
  onClose: () => void
}

/**
 * The year in full-window steps, one thing at a time. It goes on by itself until you pause it, or
 * with the arrow keys, a click or Space. With less motion it waits for you.
 */
export function Wrapped({ stats, story, onClose }: Props) {
  // The steps stay while an import adds messages.
  const [told] = useState(() => ({ stats, story }))
  const slides = useMemo(() => slidesOf(told.stats, told.story), [told])
  const [at, setAt] = useState(0)
  const [reduced] = useState(still)
  const [paused, setPaused] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const last = slides.length // the card comes after the steps
  const go = useCallback(
    (delta: 1 | -1) => setAt((i) => Math.min(last, Math.max(0, i + delta))),
    [last],
  )
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    root.current?.focus()
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true })
    }
  }, [])
  // Back on the first step cannot be used, and would take the focus and so the keys with it.
  useEffect(() => {
    if (at === 0) root.current?.focus()
  }, [at])
  const onKeyDown = (event: KeyboardEvent): void => {
    trapTab(event, root.current)
    const act = {
      ArrowRight: () => go(1),
      ArrowLeft: () => go(-1),
      ' ': () => go(1),
      Enter: () => go(1),
      p: () => setPaused((v) => !v),
      Escape: onClose,
    }[event.key]
    const control = /^(BUTTON|INPUT)$/.test((event.target as HTMLElement).tagName)
    if (!act || event.ctrlKey || event.metaKey || event.altKey) return
    if (control && (event.key === ' ' || event.key === 'Enter')) return
    event.preventDefault()
    act()
  }
  const slide = slides[at]
  return (
    <div
      ref={root}
      className="wrapped"
      data-look={slide?.look ?? 'card'}
      data-paused={paused}
      role="dialog"
      aria-modal="true"
      aria-label="Wrapped"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onClick={(event) => {
        if (!slide || (event.target as HTMLElement).closest('button, li[data-tip]')) return
        go(event.clientX < window.innerWidth / 3 ? -1 : 1)
      }}
    >
      <div className="wr-steps" aria-hidden="true">
        {[...slides, null].map((s, i) => (
          <i key={s?.id ?? 'card'} data-on={i < at || at === last}>
            {i === at && at < last && !reduced && <b onAnimationEnd={() => go(1)} />}
          </i>
        ))}
      </div>
      <div className="wr-tools">
        {!reduced && slide && (
          <button
            type="button"
            className="icon-btn"
            aria-label={paused ? t('Play') : t('Pause')}
            onClick={() => setPaused(!paused)}
          >
            {paused ? <Play size={20} /> : <Pause size={20} />}
          </button>
        )}
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
          <X size={20} />
        </button>
      </div>
      {/* Stays the same element, or a screen reader does not notice the next step. */}
      <div className="wr-stage" aria-live="polite">
        {slide ? (
          <section key={slide.id} className="wr-slide" data-id={slide.id}>
            <h2>{slide.line}</h2>
            {slide.art && <div className="wr-art">{slide.art}</div>}
            {slide.rest && <div className="wr-rest">{slide.rest}</div>}
          </section>
        ) : (
          <Card stats={told.stats} story={told.story} />
        )}
      </div>
      <footer className="wr-foot">
        <button type="button" className="btn" disabled={at === 0} onClick={() => go(-1)}>
          Back
        </button>
        {slide ? (
          <button type="button" className="btn primary" onClick={() => go(1)}>
            Next
          </button>
        ) : (
          <span>
            <button type="button" className="btn" onClick={() => setAt(0)}>
              <RotateCcw size={16} aria-hidden="true" /> Again
            </button>
            <button type="button" className="btn primary" onClick={onClose}>
              Done
            </button>
          </span>
        )}
      </footer>
    </div>
  )
}

/** The last step: a picture to share, without anybody's name unless you want them on it. */
function Card({ stats, story }: Omit<Props, 'onClose'>) {
  const showToast = useStore((s) => s.showToast)
  const [names, setNames] = useState(false)
  const [picture, setPicture] = useState<{ blob: Blob; url: string } | null>(null)
  useEffect(() => {
    let alive = true
    let url = ''
    drawCard(stats, story, names)
      .then((blob) => {
        if (!alive) return
        url = URL.createObjectURL(blob)
        setPicture({ blob, url })
      })
      .catch(() => alive && showToast('Could not make the picture', { tone: 'error' }))
    return () => {
      alive = false
      URL.revokeObjectURL(url)
    }
  }, [stats, story, names, showToast])
  const copy = async (blob: Blob): Promise<void> => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      showToast('Copied', { tone: 'done' })
    } catch {
      showToast('Could not copy', { tone: 'error' })
    }
  }
  return (
    <section className="wr-slide wr-card">
      <div className="wr-picture">
        {picture && <img src={picture.url} alt="Your year in numbers, as a picture to share" />}
      </div>
      <div>
        <h2>{stats.year === 0 ? t('That was everything') : t('That was {0}', stats.year)}</h2>
        <div className="wr-rest">
          <p>All of this was counted on your own computer. Nobody else saw it.</p>
          <p>The picture has only numbers and emoji, so you can share it.</p>
        </div>
        <label className="wr-names">
          <input type="checkbox" checked={names} onChange={(e) => setNames(e.target.checked)} />
          Show the names of my top three
        </label>
        <p className="wr-share">
          <button
            type="button"
            className="btn primary"
            disabled={!picture}
            onClick={() =>
              picture &&
              downloadBlob(picture.blob, fileName(`Atrium Wrapped ${stats.year || ''}`, 'png'))
            }
          >
            <Download size={16} aria-hidden="true" /> Save image
          </button>
          <button
            type="button"
            className="btn"
            disabled={!picture}
            onClick={() => picture && void copy(picture.blob)}
          >
            <Copy size={16} aria-hidden="true" /> Copy image
          </button>
        </p>
      </div>
    </section>
  )
}
