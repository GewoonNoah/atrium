import { Download } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Logo } from '@/components/Logo'
import { NetworkBadge } from '@/components/NetworkBadge'
import { Courtyard } from './Courtyard'
import { Desktop } from './Desktop'
import { Door } from './Door'
import { Mark } from './Mark'
import { Merge } from './Merge'
import { OpenSource } from './OpenSource'
import { Plan } from './Plan'
import { Walk } from './Walk'
import './landing.css'

const REPO = 'https://github.com/IAMichan/Atrium'
const RELEASES = `${REPO}/releases`

/** The networks, and the colour of the light behind their door. */
const NETWORKS = [
  ['whatsapp', 'WhatsApp', '#25d366'],
  ['telegram', 'Telegram', '#37aee2'],
  ['signal', 'Signal', '#4a54ff'],
  ['instagram', 'Instagram', '#f0386b'],
  ['messenger', 'Messenger', '#8a45ff'],
  ['slack', 'Slack', '#ecb22e'],
  ['teams', 'Teams', '#6a6fe0'],
  ['discord', 'Discord', '#5865f2'],
  ['linkedin', 'LinkedIn', '#1c7fe0'],
  ['gmessages', 'Google Messages', '#2f86ff'],
  ['twitter', 'X', '#a9bccb'],
  ['snapchat', 'Snapchat', '#ffe600'],
  ['t3code', 'T3 Code', '#b49be8'],
  ['bluesky', 'Bluesky', '#1f92ff'],
] as const

const MORE = [
  [
    'Find it at once',
    'Search runs on your own computer: about 10 ms in a test with half a million messages.',
  ],
  ['Hands on the keys', 'Press Ctrl K to search, jump to a chat or run any command.'],
  ['Not now', 'Snooze a chat until it suits you. Write a message tonight and send it tomorrow.'],
  ['Read in peace', 'Read a chat without the other side seeing it. You choose for each chat.'],
  ['Hands free', 'Hear your messages and answer with your voice while you do something else.'],
  [
    'With your AI agent',
    'Let an agent catch up for you. It is off until you allow it, and you choose how much it may do.',
  ],
] as const

const outside = { target: '_blank', rel: 'noreferrer' } as const

/** What Atrium is, for who opens the address of a server without being signed in. */
export function Landing({ onSignIn }: { onSignIn: () => void }) {
  const page = useRef<HTMLDivElement>(null)
  const walk = useRef<HTMLDivElement>(null)
  const [daylight, setDaylight] = useState(false)
  const [past, setPast] = useState(false)

  useEffect(() => {
    // The page scrolls in here, so the keys that scroll have to end up here too.
    page.current?.focus({ preventScroll: true })
    const watch = new IntersectionObserver(
      ([entry]) => setPast(!entry?.isIntersecting),
      // Only what is behind the header counts.
      { root: page.current, rootMargin: '-60px 0px -90% 0px' },
    )
    if (walk.current) watch.observe(walk.current)
    const reveal = new IntersectionObserver(
      (entries) => {
        // What comes into view together goes one after the other.
        entries
          .filter((entry) => entry.isIntersecting)
          .forEach(({ target }, i) => {
            if (target instanceof HTMLElement) target.style.setProperty('--turn', `${i}`)
            target.setAttribute('data-seen', '')
            reveal.unobserve(target)
          })
      },
      { root: page.current, threshold: 0.5 },
    )
    for (const el of page.current?.querySelectorAll('[data-reveal]') ?? []) reveal.observe(el)
    return () => {
      watch.disconnect()
      reveal.disconnect()
    }
  }, [])

  const download = (
    <a className="land-btn solid" href={RELEASES} {...outside}>
      <Download size={18} aria-hidden="true" />
      Download for desktop
    </a>
  )
  return (
    <div className="landing" ref={page} tabIndex={-1}>
      <header className="land-head" data-place={past ? 'page' : daylight ? 'court' : 'hall'}>
        <span className="land-brand">
          <Logo size={30} />
          Atrium
        </span>
        <nav aria-label="Atrium">
          <button
            type="button"
            className="land-link"
            onClick={() => document.getElementById('desktop-app')?.scrollIntoView()}
          >
            Desktop app
          </button>
          <a href={REPO} {...outside}>
            <Mark of="github" />
            <span>GitHub</span>
          </a>
          <button type="button" className="land-enter" onClick={onSignIn}>
            Sign in
          </button>
        </nav>
      </header>

      <main>
        <div ref={walk}>
          <Walk scroller={page} onPlace={setDaylight}>
            <h1>
              <span>Come in.</span> <span>Everyone is here.</span>
            </h1>
            <p>
              WhatsApp, Signal, Slack, your mail and eleven more, together in one calm inbox on your
              own computer.
            </p>
            <div className="land-actions">
              {download}
              <button type="button" className="land-btn" onClick={onSignIn}>
                Sign in
              </button>
            </div>
            <small>Free and open source, for Mac, Windows and Linux.</small>
          </Walk>
        </div>

        <Merge />

        <section className="land-doors land-wide">
          <h2>A door for every network.</h2>
          <ul>
            {NETWORKS.map(([id, name, glow]) => (
              <Door key={id} name={name} glow={glow}>
                <NetworkBadge id={id} size={48} brand />
              </Door>
            ))}
            <Door name="Gmail, Outlook and IMAP" glow="#1fc2a9">
              <span className="land-at" aria-hidden="true">
                @
              </span>
            </Door>
          </ul>
        </section>

        <Desktop releases={RELEASES} />

        <section className="land-house">
          <div className="land-wide">
            <div className="land-copy">
              <h2>Your house. Your keys.</h2>
              <p>
                Your messages, contacts and files live in a database on your own computer. Atrium
                talks to each network directly.
              </p>
              <dl>
                <div>
                  <dt>Nobody counts you</dt>
                  <dd>No telemetry, and no account needed to use the app.</dd>
                </div>
                <div>
                  <dt>Sealed to your browser</dt>
                  <dd>
                    Away from home you open the same inbox here. The server in between cannot read
                    along.
                  </dd>
                </div>
              </dl>
            </div>
            <Plan />
          </div>
        </section>

        <section className="land-more land-wide">
          <h2>Room for how you work.</h2>
          <dl>
            {MORE.map(([title, text]) => (
              <div key={title}>
                <dt>{title}</dt>
                <dd>{text}</dd>
              </div>
            ))}
          </dl>
        </section>

        <OpenSource repo={REPO} />

        <section className="land-last">
          <div className="land-gate">
            <Courtyard />
            <h2>The door is open.</h2>
            <div className="land-actions">
              {download}
              <button type="button" className="land-btn" onClick={onSignIn}>
                Sign in
              </button>
            </div>
          </div>
          <p className="land-risk">
            Atrium is an early beta and uses unofficial clients. As with any app that uses them, a
            network can limit or ban your account.{' '}
            <a href={`${REPO}#risks`} {...outside}>
              Read the risks before you connect one.
            </a>
          </p>
        </section>
      </main>

      <footer className="land-foot land-wide">
        <span>The names and logos of the networks belong to their owners.</span>
        <nav aria-label="More about Atrium">
          <a href={`${REPO}/blob/main/docs/privacy.md`} {...outside}>
            Privacy
          </a>
          <a href={`${REPO}/blob/main/docs/faq.md`} {...outside}>
            Questions
          </a>
          <a href={REPO} {...outside}>
            Source code
          </a>
        </nav>
      </footer>
    </div>
  )
}
