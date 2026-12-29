import {
  Archive,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  Filter,
  FolderInput,
  Forward,
  Inbox,
  Mail,
  MailOpen,
  MessageCircle,
  Reply,
  ReplyAll,
  Search,
  ShieldAlert,
  Star,
  Trash2,
  Undo2,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Tick } from '@/components/Tick'
import type { MailMessage } from '@/api/mail'
import { pageDoesMore, pageLabel, writesHere } from '@/lib/mail'
import { showMailKey, type MailKey } from '@/lib/mailKeys'
import { ruleFrom } from '@/lib/mailRules'
import { useStore } from '@/store'
import { readsHere } from '@/store/selectors'
import { answerMail, type AnswerKind } from './compose'
import { toggleStar, toggleUnread } from './keys'
import { askSnooze } from './later'
import { FolderChoices } from './MoveMenu'
import { mailboxOf, useMailRole } from './role'
import { searchAllMail } from './searchAll'
import { shareMail } from './share'

// What they do is done at once; the others open something first.
const DOES = new Set<MailKey>(['unread', 'star', 'archive', 'junk', 'trash'])

/** What can be done with a mail in a list, or with all that are selected there. */
export function MailMenu({
  ids,
  inInbox = false,
  close,
}: {
  ids: readonly string[]
  /** Between the chats, where a mail opens beside the list. */
  inInbox?: boolean
  close: () => void
}) {
  const [moving, setMoving] = useState(false)
  const found = useStore(
    useShallow((s) => ids.flatMap((id) => (s.mail.messages[id] ? [s.mail.messages[id]] : []))),
  )
  const boxes = useStore((s) => s.mail.boxes)
  const mailbox = useStore(() => mailboxOf(ids))
  const hotkeys = useStore((s) => s.prefs.hotkeys)
  const one = found.length === 1 ? found[0] : undefined
  const here = useStore((s) => !inInbox || (!!one && readsHere(s, one.id)))
  const { folder, role } = useMailRole(one)
  const loadFrom = found.every((m) => !m.web) ? mailbox : null
  // Where a mail is tells what fits. The page of a web mailbox does not have to wake up for that.
  useEffect(() => {
    const s = useStore.getState()
    if (loadFrom && !s.mail.folders[loadFrom]) void s.loadMailFolders(loadFrom)
  }, [loadFrom])
  const pages = useMemo(() => new Map(boxes.map((b) => [b.id, b])), [boxes])
  if (found.length === 0) return null

  const s = useStore.getState()
  const boxOf = (m: MailMessage) => pages.get(m.mailbox_id)
  /** The page of Gmail cannot do these. */
  const more = found.every((m) => !m.web || pageDoesMore(boxOf(m)))
  const unread = found.some((m) => m.unread)
  const starred = found.every((m) => m.starred)
  const away = role === 'archive' || role === 'trash' || role === 'junk'

  /** `does`: changes the mail right away, which a phone lets you feel. */
  const item = (
    icon: LucideIcon,
    label: string,
    run: () => void,
    action?: MailKey,
    does = !!action && DOES.has(action),
  ) => {
    const Icon = icon
    const keys = action ? showMailKey(action, hotkeys) : ''
    return (
      <button
        type="button"
        className="menu-item"
        onClick={() => {
          close()
          run()
        }}
      >
        <Icon size={15} aria-hidden="true" />
        <span className="truncate">{label}</span>
        {keys && <span className="hint keys">{keys}</span>}
        {does && <Tick />}
      </button>
    )
  }

  if (moving && mailbox)
    return (
      <div className="mail-move">
        <button type="button" className="menu-item menu-back" onClick={() => setMoving(false)}>
          <ChevronLeft size={15} aria-hidden="true" />
          <span>Move to a folder</span>
        </button>
        <FolderChoices
          ids={ids}
          mailbox={mailbox}
          from={one && (folder?.id ?? one.folder ?? one.folder_id)}
          close={close}
        />
      </div>
    )

  // The answer is written beside the list, with the mail behind it, or in the page of Gmail.
  const answer = (m: MailMessage, kind: AnswerKind) => (): void => {
    if (!m.web || writesHere(boxOf(m))) {
      if (inInbox) s.openInboxMail(m.id)
      else s.openMessageMail(m.id)
    }
    void answerMail(m.id, kind)
  }
  const mine = !!one && one.from.email.toLowerCase() === boxOf(one)?.email.toLowerCase()
  const who = one && (mine ? one.to?.[0] : one.from)?.email
  const several = !!one && (one.to?.length ?? 0) + (one.cc?.length ?? 0) > 1
  return (
    <>
      {!one && <span className="menu-note">{`${found.length} selected`}</span>}
      {one && here && role !== 'drafts' && (
        <>
          {item(Reply, 'Reply', answer(one, 'reply'), 'reply')}
          {several && item(ReplyAll, 'Reply to all', answer(one, 'replyAll'), 'replyAll')}
          {item(Forward, 'Forward', answer(one, 'forward'), 'forward')}
          <div className="menu-sep" role="separator" />
        </>
      )}
      {one?.web && item(ExternalLink, pageLabel(boxOf(one)), () => s.openInPage(one.id))}
      {item(
        unread ? MailOpen : Mail,
        unread ? 'Mark as read' : 'Mark as unread',
        () => toggleUnread(ids),
        'unread',
      )}
      {more &&
        item(Star, starred ? 'Remove the star' : 'Add a star', () => toggleStar(ids), 'star')}
      {one?.snoozed_until
        ? item(Undo2, 'Back to the inbox now', () => void s.snoozeMail(ids, 0), 'snooze', true)
        : !away &&
          role !== 'drafts' &&
          role !== 'sent' &&
          item(Clock, 'Snooze', () => askSnooze(ids), 'snooze')}
      {away
        ? item(
            Inbox,
            'Move to the inbox',
            () => void s.moveMail(ids, { role: 'inbox' }),
            undefined,
            true,
          )
        : item(Archive, 'Archive', () => void s.moveMail(ids, { role: 'archive' }), 'archive')}
      {more && mailbox && (
        <button type="button" className="menu-item" onClick={() => setMoving(true)}>
          <FolderInput size={15} aria-hidden="true" />
          <span className="truncate">Move to a folder</span>
          <ChevronRight size={14} className="menu-more" aria-hidden="true" />
        </button>
      )}
      {more &&
        role !== 'junk' &&
        role !== 'drafts' &&
        !mine &&
        item(ShieldAlert, 'Move to junk', () => void s.moveMail(ids, { role: 'junk' }), 'junk')}
      {role !== 'trash' &&
        item(Trash2, 'Move to the trash', () => void s.moveMail(ids, { role: 'trash' }), 'trash')}
      {one && role !== 'drafts' && (
        <>
          <div className="menu-sep" role="separator" />
          {who && item(Search, 'All mail from this person', () => searchAllMail(`from:${who}`))}
          {!one.web &&
            !mine &&
            item(Filter, 'Make a rule of this…', () =>
              s.openDialog({ type: 'mail-rule', rule: ruleFrom(one) }),
            )}
          {item(MessageCircle, 'Send to a chat…', () => void shareMail(one.id))}
        </>
      )}
    </>
  )
}
