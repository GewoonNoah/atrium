import { Mail, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Avatar } from '@/components/Avatar'
import { dropNotice, useNotices, type Notice } from '@/lib/notices'
import { openNotifiedChat } from '@/lib/openNotified'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { openChatWindow } from '@/web/ownWindow'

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
  if (s.soloKey) {
    // A window for one chat has no room for another one.
    if (!n.key || n.key === s.soloKey) return
    if (isWebVersion) openChatWindow(n.key)
    else window.atrium?.openChatWindow(n.key)
  } else if (isMail(n)) s.openMailLink(n.chatId)
  else openNotifiedChat(n.chatId)
}

function Card({ notice }: { notice: Notice }) {
  const { title, body, face, tag } = notice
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
        {face ? (
          <Avatar
            name={face.name}
            seed={face.seed}
            url={face.url}
            size={36}
            networks={[face.network]}
          />
        ) : (
          <span className="notice-icon">
            <Mail size={18} aria-hidden="true" />
          </span>
        )}
        <span className="notice-text">
          <b className="truncate">{title}</b>
          <span>{body}</span>
        </span>
      </button>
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
