import { CheckCheck, Moon, Search } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { NetworkBadge } from '@/components/NetworkBadge'
import { Face } from './Face'
import './rooms.css'

const nth = (i: number) => ({ '--i': i }) as CSSProperties

/** How wide the messages on the wall of the first room are, row by row. */
const WALL = [
  [64, 120, 46, 92, 70, 132, 54, 88],
  [110, 52, 84, 140, 60, 76, 118, 48],
  [58, 96, 128, 50, 104, 66, 82, 124],
  [122, 70, 56, 98, 134, 48, 90, 62],
  [76, 130, 62, 86, 52, 116, 72, 100],
  [98, 54, 112, 68, 126, 80, 46, 106],
]

const CAUGHT_UP = [
  ['whatsapp', 'Bring the good coffee'],
  ['slack', 'The header can ship today'],
  ['telegram', 'Jonas tests on Friday'],
] as const

const VOICE = [5, 9, 16, 11, 22, 30, 18, 26, 38, 24, 34, 20, 28, 40, 26, 16, 30, 21, 12, 18, 8]

const ROOMS: { id: string; title: string; text: string; scene: ReactNode }[] = [
  {
    id: 'find',
    title: 'Find it at once',
    text: 'Search runs on your own computer: about 10 ms in a test with half a million messages.',
    scene: (
      <>
        <div className="room-wall">
          {WALL.map((row, i) => (
            <div key={i}>
              {[...row, ...row].map((width, j) => (
                <i key={j} style={{ width }} />
              ))}
            </div>
          ))}
        </div>
        <div className="room-search">
          <Search size={18} />
          <span>ferry</span>
        </div>
        <div className="room-found">
          <span className="land-portrait">
            <Face who="jonas" />
            <NetworkBadge id="telegram" size={17} brand />
          </span>
          <span>
            <b>Jonas Lind</b>
            <small>
              The <mark>ferry</mark> is at 8:15
            </small>
          </span>
        </div>
      </>
    ),
  },
  {
    id: 'keys',
    title: 'Hands on the keys',
    text: 'Press Ctrl K to search, jump to a chat or run any command.',
    scene: (
      <>
        <div className="room-palette">
          <p>
            <span className="land-portrait">
              <Face who="emma" />
            </span>
            Emma Clarke
          </p>
          <p>
            <Moon size={17} />
            Remind me tomorrow at 9:00
          </p>
        </div>
        <div className="room-caps">
          <span className="wide">
            <kbd>Ctrl</kbd>
          </span>
          <span>
            <kbd>K</kbd>
          </span>
        </div>
      </>
    ),
  },
  {
    id: 'later',
    title: 'Not now',
    text: 'Snooze a chat until it suits you. Write a message tonight and send it tomorrow.',
    scene: (
      <>
        <div className="room-window">
          <div className="room-night" />
          <div className="room-wheel">
            <i />
            <i />
          </div>
          <svg viewBox="0 0 160 60" preserveAspectRatio="none">
            <path d="M0 34q34-30 76-8t84-8v42H0z" fill="#3f8f86" />
            <path d="M0 46q44-18 90-4t70-4v22H0z" fill="#14504b" />
          </svg>
        </div>
        <div className="room-note">
          <span>Lunch today?</span>
          <span>
            <Moon size={15} />
            Tomorrow at 09:00
          </span>
        </div>
      </>
    ),
  },
  {
    id: 'peace',
    title: 'Read in peace',
    text: 'Read a chat without the other side seeing it. You choose for each chat.',
    scene: (
      <>
        <div className="room-lamp">
          <i />
        </div>
        <div className="room-read">
          <p>Are you coming on Saturday?</p>
          <small>
            <CheckCheck size={15} />
            Sanne sees: delivered
          </small>
        </div>
      </>
    ),
  },
  {
    id: 'aloud',
    title: 'Hands free',
    text: 'Hear your messages and answer with your voice while you do something else.',
    scene: (
      <>
        <div className="room-voice">
          {VOICE.map((height, i) => (
            <i key={i} style={{ ...nth(i), height }} />
          ))}
        </div>
        <div className="room-speaker">
          <i style={nth(0)} />
          <i style={nth(1)} />
          <i style={nth(2)} />
          <Face who="ben" />
        </div>
      </>
    ),
  },
  {
    id: 'agent',
    title: 'With your AI agent',
    text: 'Let an agent catch up for you. It is off until you allow it, and you choose how much it may do.',
    scene: (
      <div className="room-agent">
        <div className="room-levels">
          <span>Read</span>
          <span>Ask me first</span>
          <span>Everything</span>
        </div>
        <b>While you were away</b>
        {CAUGHT_UP.map(([id, text], i) => (
          <p key={id} style={nth(i)}>
            <NetworkBadge id={id} size={24} brand />
            {text}
          </p>
        ))}
      </div>
    ),
  },
]

/** A house cut open. The light goes on in each room when the visitor gets there. */
export function Rooms() {
  return (
    <section className="land-more land-wide">
      <h2>Room for how you work.</h2>
      <ul className="land-rooms">
        {ROOMS.map(({ id, title, text, scene }) => (
          <li key={id} className={`room ${id}`} data-reveal>
            <div className="room-scene" aria-hidden="true">
              {scene}
            </div>
            <div className="room-floor">
              <h3>{title}</h3>
              <p>{text}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
