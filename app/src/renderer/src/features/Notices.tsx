import { CalendarDays, Mail, Video } from 'lucide-react'
import { useCallback } from 'react'
import { Avatar } from '@/components/Avatar'
import { Toast, Toasts } from '@/components/Toast'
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
    <Toasts look="arrival">
      {list.map((n) => (
        <Card key={n.id} notice={n} />
      ))}
    </Toasts>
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
    <span className="toast-icon">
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
  const close = useCallback(() => dropNotice(tag), [tag])
  return (
    <Toast
      look="arrival"
      picture={<Picture {...notice} />}
      title={title}
      text={body}
      onOpen={() => open(notice)}
      extra={
        join && (
          <a
            className="btn primary"
            href={join}
            target="_blank"
            rel="noreferrer noopener"
            onClick={close}
          >
            <Video size={15} aria-hidden="true" /> Join
          </a>
        )
      }
      ms={SHOWN_MS}
      onClose={close}
    />
  )
}
