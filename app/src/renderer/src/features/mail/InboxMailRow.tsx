import {
  Archive,
  Clock,
  ExternalLink,
  Forward,
  Mail,
  MailOpen,
  MoreHorizontal,
  Paperclip,
  Reply,
  Star,
  Trash2,
  type LucideIcon,
} from 'lucide-react'
import { memo, type KeyboardEvent, type MouseEvent } from 'react'
import { useFaceSize } from '@/hooks/useFaceSize'
import { useNow } from '@/hooks/useNow'
import { pageDoesMore, pageLabel, personName, placeOf, writesHere } from '@/lib/mail'
import { showMailKey, type MailKey } from '@/lib/mailKeys'
import { mailRowKey } from '@/lib/mixed'
import { formatRelative } from '@/lib/time'
import { useStore } from '@/store'
import { mailBeside, readsHere } from '@/store/selectors'
import { useSwipeActions } from '../SwipeActions'
import { BoxTag } from './BoxMark'
import { answerMail } from './compose'
import { mailSwipe, toggleStar, toggleUnread } from './keys'
import { askSnooze } from './later'
import { MailFace } from './MailFace'

interface RowProps {
  id: string
  tabbable: boolean
  onMenu: (id: string, x: number, y: number) => void
}

/** A mail between the chats: the same size as a chat, so the list stays calm. */
export const InboxMailRow = memo(function InboxMailRow({ id, tabbable, onMenu }: RowProps) {
  const m = useStore((s) => s.mail.messages[id])
  const box = useStore((s) =>
    s.mail.boxes.length > 1 ? s.mail.boxes.find((b) => b.id === m?.mailbox_id) : undefined,
  )
  const active = useStore((s) => s.mail.openId === id && mailBeside(s))
  const cursor = useStore((s) => s.cursorKey === mailRowKey(id))
  const compact = useStore((s) => s.prefs.compact)
  const face = useFaceSize()
  const now = useNow()
  const fingers = useSwipeActions(() => {
    if (!m) return null
    const { right, left } = mailSwipe(m)
    const more = (): void => {
      const box = fingers.props.ref.current?.getBoundingClientRect()
      onMenu(id, (box?.right ?? 0) - 8, box?.bottom ?? 0)
    }
    return {
      right,
      left: [...left.slice(0, 1), { id: 'more', label: 'More', icon: MoreHorizontal, run: more }],
    }
  })
  if (!m) return <div className={`row-wrap${compact ? ' compact' : ''}`} />
  const name = personName(m.from)
  const { moveMail, openInboxMail, loadMailBody } = useStore.getState()

  const onContext = (event: MouseEvent): void => {
    event.preventDefault()
    onMenu(id, event.clientX, event.clientY)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return
    event.preventDefault()
    const at = event.currentTarget.getBoundingClientRect()
    onMenu(id, at.left + 48, at.top + at.height / 2)
  }
  const what = (
    <span className="row-preview truncate">
      <Mail size={12} className="row-kind" aria-label="Mail" />
      {m.subject || 'No subject'}
      {!compact && m.snippet && <span className="row-snippet"> {m.snippet}</span>}
    </span>
  )
  const marks = (
    <>
      {m.starred && <Star size={12} className="row-star" aria-label="Starred" />}
      {m.has_files && <Paperclip size={12} className="row-muted" aria-label="Has files" />}
    </>
  )

  return (
    <div
      {...fingers.props}
      className={`row-wrap${compact ? ' compact' : ''}`}
      onContextMenu={onContext}
    >
      {fingers.buttons}
      <button
        className={`row${active ? ' active' : ''}${cursor ? ' cursor' : ''}${m.unread ? ' unread' : ''}`}
        data-key={mailRowKey(id)}
        tabIndex={tabbable ? 0 : -1}
        aria-current={active || undefined}
        // Half a click ahead: the text is there when the button comes up.
        onPointerDown={(e) => {
          if (e.button === 0) void loadMailBody(id)
        }}
        onClick={() => openInboxMail(id)}
        onKeyDown={onKeyDown}
      >
        <span className="row-face">
          {m.unread && <span className="mail-dot" role="img" aria-label="Unread" />}
          <MailFace who={m.from} size={face} mail={m} />
        </span>
        <span className="row-text">
          <span className="row-line">
            <span className="row-name truncate">
              <bdi>{name}</bdi>
            </span>
            {box && <BoxTag box={box} />}
            {compact && what}
            {compact && marks}
            <span className="row-time">{formatRelative(placeOf(m), now)}</span>
          </span>
          {!compact && (
            <span className="row-line">
              {what}
              {marks}
            </span>
          )}
        </span>
      </button>
      <div className="row-tools">
        <Tool
          icon={m.unread ? MailOpen : Mail}
          label={m.unread ? 'Mark as read' : 'Mark as unread'}
          action="unread"
          onClick={() => toggleUnread([id])}
        />
        <Tool icon={Clock} label="Snooze" action="snooze" onClick={() => askSnooze([id])} />
        <Tool
          icon={Archive}
          label="Archive"
          action="archive"
          onClick={() => void moveMail([id], { role: 'archive' })}
        />
        <button
          className="icon-btn small"
          aria-label={`Actions for ${name}`}
          title="More"
          tabIndex={-1}
          onClick={(event) => {
            const at = event.currentTarget.getBoundingClientRect()
            onMenu(id, at.right - 4, at.bottom + 4)
          }}
        >
          <MoreHorizontal size={16} />
        </button>
      </div>
    </div>
  )
})

interface ActionProps {
  icon: LucideIcon
  label: string
  action: MailKey
  onClick: () => void
}

/** The shortcuts do the same, so Tab skips these. */
function Tool({ icon: Icon, label, action, onClick }: ActionProps) {
  const keys = showMailKey(
    action,
    useStore((s) => s.prefs.hotkeys),
  )
  return (
    <button
      className="icon-btn small"
      aria-label={label}
      title={keys ? `${label} (${keys})` : label}
      tabIndex={-1}
      onClick={onClick}
    >
      <Icon size={15} />
    </button>
  )
}

function Item({ icon: Icon, label, action, onClick }: ActionProps) {
  const keys = showMailKey(
    action,
    useStore((s) => s.prefs.hotkeys),
  )
  return (
    <button type="button" className="menu-item" onClick={onClick}>
      <Icon size={15} aria-hidden="true" />
      <span className="truncate">{label}</span>
      {keys && <span className="hint keys">{keys}</span>}
    </button>
  )
}

/** What can be done with a mail between the chats. */
export function InboxMailMenu({ id, close }: { id: string; close: () => void }) {
  const m = useStore((s) => s.mail.messages[id])
  const box = useStore((s) => s.mail.boxes.find((b) => b.id === m?.mailbox_id))
  const here = useStore((s) => readsHere(s, id))
  if (!m) return null
  const { moveMail, openInboxMail, openInPage } = useStore.getState()
  // The answer is written beside the list, with the mail behind it, or in the page of Gmail.
  const answer = (kind: 'reply' | 'forward'): void => {
    if (!m.web || writesHere(box)) openInboxMail(id)
    void answerMail(id, kind)
  }
  const item = (action: MailKey, icon: LucideIcon, label: string, run: () => void) => (
    <Item
      icon={icon}
      label={label}
      action={action}
      onClick={() => {
        close()
        run()
      }}
    />
  )
  return (
    <>
      {here && (
        <>
          {item('reply', Reply, 'Reply', () => answer('reply'))}
          {item('forward', Forward, 'Forward', () => answer('forward'))}
          <div className="menu-sep" role="separator" />
        </>
      )}
      {m.web && (
        <button
          type="button"
          className="menu-item"
          onClick={() => {
            close()
            openInPage(id)
          }}
        >
          <ExternalLink size={15} aria-hidden="true" />
          <span className="truncate">{pageLabel(box)}</span>
        </button>
      )}
      {item(
        'unread',
        m.unread ? MailOpen : Mail,
        m.unread ? 'Mark as read' : 'Mark as unread',
        () => toggleUnread([id]),
      )}
      {(!m.web || pageDoesMore(box)) &&
        item('star', Star, m.starred ? 'Remove the star' : 'Add a star', () => toggleStar([id]))}
      {item('snooze', Clock, 'Snooze', () => askSnooze([id]))}
      {item('archive', Archive, 'Archive', () => void moveMail([id], { role: 'archive' }))}
      {item('trash', Trash2, 'Move to the trash', () => void moveMail([id], { role: 'trash' }))}
    </>
  )
}
