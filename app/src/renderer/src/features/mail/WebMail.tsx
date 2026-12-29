import { ArrowLeft, ExternalLink, Home, List, RefreshCw, Zap } from 'lucide-react'
import { useEffect, useRef, type RefObject } from 'react'
import type { Mailbox } from '@/api/mail'
import { inAtrium } from '@/lib/mail'
import { isPane } from '@/lib/page'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { BackToBoxes } from './BackToBoxes'
import { BoxMark, boxStatus } from './BoxMark'
import { fasterWay } from './faster'
import { useOneWebPage } from './oneWebPage'
import { SignInMenu } from './SignInMenu'

/** The page lies above everything in the window, so it has to go while one of these is over it. */
const ABOVE = '.scrim, .lightbox, .menu, .float, .toast-line, .toast-card, [role="dialog"]'

/** The frame of this pane in its window, when Atrium shows a split screen. */
const paneFrame = (): Element | null => (isPane ? window.frameElement : null)

/** Whether something of the window lies over this part of the pane, or the whole pane is away. */
function coveredAround(box: DOMRect): boolean {
  const frame = paneFrame()
  if (!frame) return false
  if (window.parent.getComputedStyle(frame).visibility === 'hidden') return true
  const { x, y } = frame.getBoundingClientRect()
  const there = new DOMRect(box.x + x, box.y + y, box.width, box.height)
  return [...window.parent.document.querySelectorAll(ABOVE)].some((other) =>
    touches(there, other.getBoundingClientRect()),
  )
}

const touches = (a: DOMRect, b: DOMRect): boolean =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

/**
 * Keeps the page of a web mailbox exactly over an element, and away while something covers it. The
 * blur of the privacy screen and the lock do not reach the page, so it goes away for those too.
 */
function useWebPage(ref: RefObject<HTMLElement | null>, id: string, on: boolean): void {
  useEffect(() => {
    const el = ref.current
    const bridge = window.atrium
    if (!on || !el || !bridge?.mailWebShow) return
    let shown = ''
    let frame = 0
    const place = (): void => {
      frame = 0
      const box = el.getBoundingClientRect()
      const { away: blurred, locked } = document.documentElement.dataset
      const away = blurred !== undefined || locked !== undefined
      const covered =
        [...document.querySelectorAll(ABOVE)].some((other) =>
          touches(box, other.getBoundingClientRect()),
        ) || coveredAround(box)
      const at = paneFrame()?.getBoundingClientRect()
      const next =
        away || covered || box.width < 1 || box.height < 1
          ? 'hidden'
          : [box.x, box.y, box.width, box.height, at?.x, at?.y, window.devicePixelRatio].join()
      if (next === shown) return
      shown = next
      if (next === 'hidden') bridge.mailWebHide?.()
      else bridge.mailWebShow(id, { x: box.x, y: box.y, width: box.width, height: box.height })
    }
    // Before the next frame, so a menu and the page never show at the same time.
    const soon = (): void => {
      frame ||= requestAnimationFrame(place)
    }
    const size = new ResizeObserver(soon)
    size.observe(el)
    // Menus and dialogs come and go anywhere; this only watches while the page is on screen.
    const tree = new MutationObserver(soon)
    tree.observe(document.body, { childList: true, subtree: true })
    if (isPane) tree.observe(window.parent.document.body, { childList: true, subtree: true })
    // Right away: a window that is not in front may get no next frame.
    const privacy = new MutationObserver(place)
    privacy.observe(document.documentElement, { attributeFilter: ['data-away', 'data-locked'] })
    window.addEventListener('resize', soon)
    window.addEventListener('scroll', soon, true)
    // Things that slide in reach their place after the frame in which they appear.
    document.addEventListener('animationend', soon, true)
    place()
    return () => {
      cancelAnimationFrame(frame)
      size.disconnect()
      tree.disconnect()
      privacy.disconnect()
      window.removeEventListener('resize', soon)
      window.removeEventListener('scroll', soon, true)
      document.removeEventListener('animationend', soon, true)
      bridge.mailWebHide?.()
    }
  }, [ref, id, on])
}

export function WebMail({ box }: { box: Mailbox }) {
  const page = useRef<HTMLDivElement>(null)
  const state = useStore((s) => s.mail.web[box.id])
  const bridge = window.atrium
  const possible = !!bridge?.mailWebShow
  const { elsewhere, take } = useOneWebPage(possible)
  useWebPage(page, box.id, state?.status !== 'failed' && !elsewhere)
  const faster = useStore((s) => fasterWay(box, s.mail.boxes) !== null)
  const signedOut = state?.status === 'signed_out'
  const opening = possible && (!state || state.status === 'asleep' || state.status === 'loading')
  // Nothing to say when all is well: the mail itself shows that.
  const status = signedOut
    ? 'Sign in on the page below'
    : opening
      ? 'Loading…'
      : state?.status === 'ready'
        ? ''
        : boxStatus(box, state)

  return (
    <section className="mail-web" aria-label={box.name}>
      <header>
        <BackToBoxes />
        {inAtrium(box) && (
          <button
            className="btn mail-web-return"
            aria-label="Back to Atrium"
            title="Back to Atrium"
            onClick={() => useStore.getState().backToMailList()}
          >
            <List size={16} aria-hidden="true" />
            <span>Back to Atrium</span>
          </button>
        )}
        <button
          className="icon-btn"
          aria-label="Back"
          title="Back"
          disabled={!possible}
          onClick={() => bridge?.mailWebAction?.(box.id, 'back')}
        >
          <ArrowLeft size={17} />
        </button>
        <button
          className="icon-btn"
          aria-label="Load again"
          title="Load again"
          disabled={!possible}
          onClick={() => bridge?.mailWebAction?.(box.id, 'reload')}
        >
          <RefreshCw size={16} />
        </button>
        <button
          className="icon-btn"
          aria-label="To the inbox"
          title="To the inbox"
          disabled={!possible}
          onClick={() => bridge?.mailWebAction?.(box.id, 'home')}
        >
          <Home size={16} />
        </button>
        <BoxMark box={box} />
        <span className="mail-web-name">
          <b className="truncate">
            <bdi>{box.name}</bdi>
          </b>
          {box.email !== box.name && <span className="truncate">{box.email}</span>}
        </span>
        {status && (
          <span className="mail-web-state" role="status">
            <span className={`status-dot${opening ? ' syncing' : ' warn'}`} aria-hidden="true" />
            {status}
          </span>
        )}
        {faster && !isWebVersion && (
          <button
            className="icon-btn"
            aria-label="Faster, in Atrium itself…"
            title="Faster, in Atrium itself…"
            onClick={() => useStore.getState().openDialog({ type: 'mail-add', instead: box.id })}
          >
            <Zap size={16} />
          </button>
        )}
        {possible && <SignInMenu box={box} needed={signedOut} />}
      </header>
      <div className="mail-web-page" ref={page}>
        {!possible ? (
          <div className="empty">
            <h2>This page only opens in the desktop app</h2>
            <p>You can also open the mailbox in your browser.</p>
            <a className="btn" href={box.url} target="_blank" rel="noreferrer">
              <ExternalLink size={15} aria-hidden="true" /> Open in the browser
            </a>
          </div>
        ) : elsewhere ? (
          <div className="empty">
            <h2>Open in another part of Atrium</h2>
            <p>This page can be in one place at a time.</p>
            <button className="btn" onClick={take}>
              Show it here
            </button>
          </div>
        ) : state?.status === 'failed' ? (
          <div className="empty">
            <h2>The page did not open</h2>
            <p>Check your internet connection and try again.</p>
            <button className="btn" onClick={() => bridge.mailWebAction?.(box.id, 'reload')}>
              Try again
            </button>
          </div>
        ) : (
          opening && (
            <div className="empty">
              <span className="spinner" aria-hidden="true" />
              <p>{`Opening ${box.name}…`}</p>
            </div>
          )
        )}
      </div>
    </section>
  )
}
