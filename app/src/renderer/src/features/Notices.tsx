import { CalendarDays, Mail, Video, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Avatar } from '@/components/Avatar'
import { dropNotice, useNotices, type Notice } from '@/lib/notices'
import { isEventLink, openEventLink } from '@/lib/openEventLink'
import { openNotifiedChat } from '@/lib/openNotified'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { openChatWindow } from '@/web/ownWindow'
import { BoxMark } from './mail/BoxMark'
import { MailFace } from './mail/MailFace'

const SHOWN_MS = 6000

/** Notifications in Atrium itself, for whoever is busy in it (lib/front.ts). */
export function Notices() {
  const list = useNotices((s) => s.list)
  return (
    <div className="notices" role="status" aria-live="polite">
      {list.map((n) => (
        <Card key={n.id} notice={n} />
      ))}
    </div>
  )
}

const isMail = (n: Notice): boolean => /^mail(box)?:/.test(n.chatId)

function open(n: Notice): void {
  dropNotice(n.tag)
  const s = useStore.getState()
  if (isEventLink(n.chatId)) {
    // A window for one chat has no calendar.
    if (!s.soloKey) void openEventLink(n.chatId)
  } else if (s.soloKey) {
    // A window for one chat has no room for another one.
    if (!n.key || n.key === s.soloKey) return
    if (isWebVersion) openChatWindow(n.key)
    else window.atrium?.openChatWindow(n.key)
  } else if (isMail(n)) s.openMailLink(n.chatId)
  else openNotifiedChat(n.chatId)
}

/** Who or what it is from, as the lists of chats and mail show it. */
function Picture({ face, mail, box, chatId }: Notice) {
  if (face)
    return (
      <Avatar
        name={face.name}
        seed={face.seed}
        url={face.url}
        size={36}
        networks={[face.network]}
      />
    )
  if (mail) return <MailFace who={mail.from} size={36} mail={mail} />
  if (box) return <BoxMark box={box} size={36} />
  return (
    <span className="notice-icon">
      {isEventLink(chatId) ? (
        <CalendarDays size={18} aria-hidden="true" />
      ) : (
        <Mail size={18} aria-hidden="true" />
      )}
    </span>
  )
}

function Card({ notice }: { notice: Notice }) {
  const { title, body, tag, join } = notice
  // Somebody on their way to it must not lose it.
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (held) return
    const timer = setTimeout(() => dropNotice(tag), SHOWN_MS)
    return () => clearTimeout(timer)
  }, [held, tag])
  return (
    <div
      className="notice-card"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <button type="button" className="notice-open" onClick={() => open(notice)}>
        <Picture {...notice} />
        <span className="notice-text">
          <b className="truncate">{title}</b>
          <span>{body}</span>
        </span>
      </button>
      {join && (
        <a
          className="btn primary"
          href={join}
          target="_blank"
          rel="noreferrer noopener"
          onClick={() => dropNotice(tag)}
        >
          <Video size={15} aria-hidden="true" /> Join
        </a>
      )}
      <button
        type="button"
        className="icon-btn"
        aria-label="Dismiss"
        onClick={() => dropNotice(tag)}
      >
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  )
}
