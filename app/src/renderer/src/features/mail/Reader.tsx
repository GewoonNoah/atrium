import {
  Archive,
  ArrowLeft,
  BellRing,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  File as FileIcon,
  Filter,
  FolderInput,
  Forward,
  Inbox,
  Mail,
  MessageCircle,
  MoreHorizontal,
  Newspaper,
  PanelRight,
  PenLine,
  Reply,
  ReplyAll,
  ShieldAlert,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  SunMoon,
  type LucideIcon,
} from 'lucide-react'
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { getClient } from '@/api/session'
import type { MailAddress, MailAttachment, MailBody, MailMessage } from '@/api/mail'
import { Popover } from '@/components/Popover'
import { Tick } from '@/components/Tick'
import { formatAddress, pageDoesMore, pageLabel, personName, webMailOf } from '@/lib/mail'
import { useDarkPage } from '@/hooks/useDarkPage'
import { usePhone } from '@/hooks/useNarrow'
import { isReadyAnswer } from '@/lib/mailAnswers'
import { showMailKey, type MailKey } from '@/lib/mailKeys'
import { plainText } from '@/lib/richtext'
import { formatFileSize } from '@/lib/time'
import { useStore } from '@/store'
import { ruleFrom } from '@/lib/mailRules'
import { AiItems, AiNote, useAiHelp, type AiHelp } from './AiNote'
import { answerMail, continueDraft, mailWhen } from './compose'
import { Conversation, useConversation } from './Conversation'
import { InsightLines, useInsight } from './Insight'
import { InviteCard, useInvite } from './InviteCard'
import { toggleStar, toggleUnread } from './keys'
import { askSnooze } from './later'
import { askLeave } from './leave'
import { FolderChoices, MoveMenu } from './MoveMenu'
import {
  canShow,
  MAX_PREVIEW,
  openMailFile,
  PREVIEW,
  saveMailFile,
  saveMailFiles,
} from './openFile'
import { prepareAnswer, useAnswers } from './ready'
import { RemindChoices, RemindMenu } from './RemindMenu'
import { useMailRole } from './role'
import { PersonButton } from './PersonCard'
import { Sender } from './Sender'
import { shareMail, shareMailFile } from './share'
import { attempt } from './pages/kit'
import { MailDetails } from './MailDetails'
import { MailFace } from './MailFace'
import { MailFrame } from './MailFrame'
import { canPlan, MailMoments, planMail } from './MailMoments'
import { factsOf } from '../thread-parts/Facts'

export function Reader({ id }: { id: string }) {
  const row = useStore((s) => s.mail.messages[id])
  const body = useStore((s) => s.mail.bodies[id])
  const problem = useStore((s) => s.mail.problems[id])
  const box = useStore((s) => s.mail.boxes.find((b) => b.id === row?.mailbox_id))
  const [asked, setAsked] = useState(false)
  const [original, setOriginal] = useState(false)
  // Kept when the frame is made again, so that the page stays where it is.
  const [height, setHeight] = useState<number>()
  const byItself = useStore((s) => s.prefs.mailImages)
  const images = asked || (byItself && !body?.junk)
  const about = useStore((s) => s.mail.about)
  // Somebody else in this mail that the panel is about, until it closes.
  const [picked, setPicked] = useState<MailAddress | null>(null)
  if (picked && !about) setPicked(null)
  const { loadMailBody, openInPage, openMessageMail } = useStore.getState()
  const web = !!webMailOf(id)
  // The list of a web mailbox does not know everyone, nor the time to the minute.
  const m: MailMessage | undefined =
    row && web && body
      ? { ...row, from: body.from, to: body.to, cc: body.cc, date: body.date, web }
      : row
  const insight = useInsight(id, !!body)
  const parts = useConversation(id, !!body)
  const help = useAiHelp(body, parts)
  // The files of a web mailbox stay in its page, and an invitation is one.
  const invite = useInvite(web ? undefined : body)
  const pictures = usePictures(id, web ? body : undefined)
  const setAbout = (on: boolean): void =>
    useStore.setState((s) => ({ mail: { ...s.mail, about: on } }))

  if (!m) {
    return (
      <section className="mail-reader" aria-label="Mail">
        {problem !== undefined ? (
          <div className="empty">
            <h2>This mail is not here any more</h2>
            <p>{problem}</p>
          </div>
        ) : (
          <div className="empty">
            <span className="spinner" role="status" aria-label="Opening" />
          </div>
        )}
      </section>
    )
  }
  const files = (body?.attachments ?? []).filter(
    // The card has its own button for this one.
    (a) => !a.inline && a.part !== invite.invite?.part,
  )
  const mine = m.from.email.toLowerCase() === box?.email.toLowerCase()
  // About your own mail the other side is who it went to.
  const who = mine ? (m.to?.[0] ?? m.from) : m.from
  const shown = picked ?? who
  const verified = mine ? undefined : insight?.verified
  // Nothing to pay or call from a mail that Atrium warns about, and that is only known a moment later.
  const trusted = !!insight && !body?.junk && !insight.warnings?.some((w) => w.level === 'caution')
  const showPerson = (person: MailAddress): void => {
    setAbout(true)
    setPicked(person)
  }
  return (
    <>
      <section className="mail-reader" aria-label="Mail">
        <Toolbar
          m={m}
          body={body}
          help={help}
          talk={parts.length > 1}
          mine={mine}
          about={about}
          page={web ? pageLabel(box) : null}
          original={original}
          onOriginal={() => setOriginal(!original)}
          onAbout={() => setAbout(!about)}
        />
        <div className="mail-scroll scroll" tabIndex={0}>
          <StuckTitle title={m.subject || 'No subject'} />
          <header className="mail-head">
            <h2 dir="auto">{m.subject || 'No subject'}</h2>
            <div className="mail-who">
              <button
                className="mail-face"
                aria-label={`About ${personName(who)}`}
                title="About this person (I)"
                aria-expanded={about}
                onClick={() => setAbout(!about)}
              >
                <MailFace who={m.from} size={36} mail={m} />
              </button>
              <div>
                <PersonButton
                  who={m.from}
                  mail={m}
                  verified={verified}
                  className="mail-from"
                  onAbout={() => showPerson(m.from)}
                >
                  <b className="truncate" dir="auto">
                    {personName(m.from)}
                  </b>
                  {m.from.name && <span className="truncate">{m.from.email}</span>}
                </PersonButton>
                <People m={m} own={box?.email ?? ''} onAbout={showPerson} />
              </div>
              <time dateTime={new Date(m.date).toISOString()}>{mailWhen(m.date)}</time>
            </div>
            {files.length > 0 &&
              (web && !pageDoesMore(box) ? (
                <PageFiles files={files} label={pageLabel(box)} onOpen={() => openInPage(id)} />
              ) : (
                <Files id={id} title={m.subject} files={files} web={web} />
              ))}
          </header>
          <InsightLines m={m} insight={insight} images={images} />
          <InviteCard state={invite} m={m} />
          {body?.has_html && !invite.invite && <MailMoments m={m} body={body} />}
          {body?.has_html && !mine && !m.list && trusted && <MailDetails m={m} body={body} />}
          <AiNote help={help} />
          <ReadyNote id={id} />
          <Conversation key={id} id={id} parts={parts} onAbout={showPerson} />
          {body?.remote_images && !images && (
            <div className="mail-notice">
              <span>
                {body.junk
                  ? 'Pictures from the internet are off in junk. They tell the sender that you opened this.'
                  : 'Pictures from the internet are off. They tell the sender that you opened this.'}
              </span>
              <button className="btn" onClick={() => setAsked(true)}>
                Load images
              </button>
            </div>
          )}
          {body?.hidden_pictures && pictures.busy && (
            <p className="mail-quiet" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>Getting the pictures…</span>
            </p>
          )}
          {body?.hidden_pictures && !pictures.busy && (
            <div className="mail-notice">
              <span>Some pictures in this mail only show in its own page.</span>
              <button className="btn" onClick={() => openInPage(id)}>
                {pageLabel(box)}
              </button>
            </div>
          )}
          {body ? (
            body.has_html ? (
              // A new frame for every address: changing it would add to the history of the window.
              <MailFrame
                key={`${images} ${pictures.version}`}
                id={id}
                title={m.subject || 'Mail'}
                images={images}
                original={original}
                height={height}
                onHeight={setHeight}
              />
            ) : (
              <div className="mail-text" dir="auto">
                {plainText(
                  body.text ?? '',
                  factsOf(m.subject, m.date, formatAddress(m.from), { type: 'mail', id }),
                )}
              </div>
            )
          ) : problem ? (
            <div className="empty">
              <h2>This mail could not be opened</h2>
              <p>{problem}</p>
              <button
                className="btn"
                onClick={() => (web ? openMessageMail(id) : void loadMailBody(id))}
              >
                Try again
              </button>
              {web && (
                <button className="btn" onClick={() => openInPage(id)}>
                  {pageLabel(box)}
                </button>
              )}
            </div>
          ) : (
            <div className="empty">
              <span className="spinner" role="status" aria-label="Opening" />
            </div>
          )}
        </div>
      </section>
      {about && (
        <Sender
          key={shown.email}
          who={shown}
          verified={shown.email === m.from.email ? verified : undefined}
          current={id}
          onClose={() => setAbout(false)}
        />
      )}
    </>
  )
}

/** The title on one line, above the mail once the title itself is scrolled away. */
function StuckTitle({ title }: { title: string }) {
  const [stuck, setStuck] = useState(false)
  const line = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const heading = line.current?.parentElement?.querySelector('.mail-head h2')
    if (!heading) return
    const watch = new IntersectionObserver(
      ([entry]) => setStuck(!!entry && !entry.isIntersecting),
      { root: line.current!.parentElement },
    )
    watch.observe(heading)
    return () => watch.disconnect()
  }, [])
  return (
    <div ref={line} className={`mail-stuck${stuck ? ' on' : ''}`} aria-hidden="true">
      <div className="truncate" dir="auto">
        {title}
      </div>
    </div>
  )
}

function Tool({
  icon: Icon,
  label,
  action,
  on,
  does,
  onClick,
}: {
  icon: LucideIcon
  label: string
  action?: MailKey
  on?: boolean
  /** Changes the mail right away, which a phone lets you feel. */
  does?: boolean
  onClick: () => void
}) {
  const hotkeys = useStore((s) => s.prefs.hotkeys)
  const keys = action ? showMailKey(action, hotkeys) : ''
  return (
    <button
      className={`icon-btn${on ? ' on' : ''}${action === 'star' ? ' star' : ''}`}
      aria-label={label}
      aria-pressed={on}
      title={keys ? `${label} (${keys})` : label}
      onClick={onClick}
    >
      <Icon size={17} />
      {does && <Tick />}
    </button>
  )
}

function Toolbar({
  m,
  body,
  help,
  talk,
  mine,
  about,
  page,
  original,
  onOriginal,
  onAbout,
}: {
  m: MailMessage
  body: MailBody | undefined
  help: AiHelp
  talk: boolean
  mine: boolean
  about: boolean
  /** For a web mailbox: what the button that opens its page says. */
  page: string | null
  /** In the dark theme: the colors as the sender chose them. */
  original: boolean
  onOriginal: () => void
  onAbout: () => void
}) {
  const { folder, role } = useMailRole(m)
  const { moveMail, closeMessageMail, loadMailFolders, snoozeMail, openDialog, openInPage } =
    useStore.getState()
  const web = page !== null
  const dark = useDarkPage() !== ''
  // Only what is used most stays in the bar of a phone; the rest is in the menu.
  const phone = usePhone()
  const more = useStore((s) => pageDoesMore(s.mail.boxes.find((b) => b.id === m.mailbox_id)))
  // Opening a conversation from all inboxes should not wake the page to list its folders.
  useEffect(() => {
    if (!web && !useStore.getState().mail.folders[m.mailbox_id]) void loadMailFolders(m.mailbox_id)
  }, [web, m.mailbox_id, loadMailFolders])
  const ids = [m.id]
  const several = (m.to?.length ?? 0) + (m.cc?.length ?? 0) > 1
  const canPrepare = help.ready && !web && !mine && role !== 'drafts' && role !== 'sent'
  const canStarAndMove = !web || more
  const canSnooze = role === 'inbox' || (web && (!m.folder || !!m.snoozed_until))
  const canRemind = !web && (role === 'sent' || (mine && role !== 'drafts' && !!role))
  const from = folder?.id ?? m.folder ?? m.folder_id
  const snooze = (): void => (m.snoozed_until ? void snoozeMail(ids, 0) : askSnooze(ids))
  const remind = (days: number): void =>
    void attempt(getClient().mail.follow(m.id, days), 'Atrium reminds you when nobody answers')
  const gap = <span className="mail-tools-gap" />
  return (
    <div className="mail-tools" role="toolbar" aria-label="Actions for this mail">
      <button
        className="icon-btn mail-back"
        aria-label="Back"
        title="Back"
        onClick={closeMessageMail}
      >
        <ArrowLeft size={17} />
      </button>
      {phone && role !== 'drafts' && gap}
      {role === 'drafts' ? (
        <button
          className="btn primary"
          disabled={!web && !body}
          onClick={() => (web ? openInPage(m.id) : body && continueDraft(body))}
        >
          <PenLine size={15} aria-hidden="true" /> {web ? page : 'Continue writing'}
        </button>
      ) : (
        <>
          <Tool
            icon={Reply}
            label="Reply"
            action="reply"
            onClick={() => void answerMail(m.id, 'reply')}
          />
          {!phone && several && (
            <Tool
              icon={ReplyAll}
              label="Reply to all"
              action="replyAll"
              onClick={() => void answerMail(m.id, 'replyAll')}
            />
          )}
          {!phone && (
            <Tool
              icon={Forward}
              label="Forward"
              action="forward"
              onClick={() => void answerMail(m.id, 'forward')}
            />
          )}
          {!phone && canPrepare && <PrepareTool id={m.id} />}
        </>
      )}
      {(!phone || role === 'drafts') && gap}
      {!phone && web && role !== 'drafts' && (
        <Tool icon={ExternalLink} label={page} onClick={() => openInPage(m.id)} />
      )}
      {!phone && canStarAndMove && (
        <Tool
          icon={Star}
          label={m.starred ? 'Remove the star' : 'Add a star'}
          action="star"
          does
          on={m.starred}
          onClick={() => toggleStar(ids)}
        />
      )}
      {!phone && canSnooze && (
        <Tool
          icon={m.snoozed_until ? Undo2 : Clock}
          label={m.snoozed_until ? 'Back to the inbox now' : 'Snooze'}
          action="snooze"
          does={!!m.snoozed_until}
          onClick={snooze}
        />
      )}
      {!phone && canRemind && <RemindMenu label="Remind me when nobody answers" onPick={remind} />}
      {role === 'archive' || role === 'trash' || role === 'junk' ? (
        <Tool
          icon={Inbox}
          label="Move to the inbox"
          does
          onClick={() => void moveMail(ids, { role: 'inbox' })}
        />
      ) : (
        <Tool
          icon={Archive}
          label="Archive"
          action="archive"
          does
          onClick={() => void moveMail(ids, { role: 'archive' })}
        />
      )}
      {role !== 'trash' && (
        <Tool
          icon={Trash2}
          label="Move to the trash"
          action="trash"
          does
          onClick={() => void moveMail(ids, { role: 'trash' })}
        />
      )}
      {!phone && canStarAndMove && <MoveMenu ids={ids} mailbox={m.mailbox_id} from={from} />}
      {!phone && (
        <Tool
          icon={PanelRight}
          label="About this person"
          action="about"
          on={about}
          onClick={onAbout}
        />
      )}
      <Popover
        label="More actions"
        trigger={(p) => (
          <button className="icon-btn" aria-label="More actions" title="More actions" {...p}>
            <MoreHorizontal size={17} />
          </button>
        )}
      >
        {(close) => (
          <PhoneActions
            on={phone}
            move={
              canStarAndMove ? (
                <FolderChoices ids={ids} mailbox={m.mailbox_id} from={from} close={close} />
              ) : null
            }
            remind={canRemind ? <RemindChoices close={close} onPick={remind} /> : null}
            answers={
              role !== 'drafts' && (
                <>
                  {several && (
                    <MenuButton
                      icon={ReplyAll}
                      label="Reply to all"
                      onClick={() => {
                        close()
                        void answerMail(m.id, 'replyAll')
                      }}
                    />
                  )}
                  <MenuButton
                    icon={Forward}
                    label="Forward"
                    onClick={() => {
                      close()
                      void answerMail(m.id, 'forward')
                    }}
                  />
                  {canPrepare && <PrepareTool id={m.id} close={close} />}
                  {web && (
                    <MenuButton
                      icon={ExternalLink}
                      label={page}
                      onClick={() => {
                        close()
                        openInPage(m.id)
                      }}
                    />
                  )}
                  <div className="menu-sep" role="separator" />
                </>
              )
            }
            marks={
              <>
                {canStarAndMove && (
                  <MenuButton
                    icon={Star}
                    label={m.starred ? 'Remove the star' : 'Add a star'}
                    does
                    onClick={() => {
                      close()
                      toggleStar(ids)
                    }}
                  />
                )}
                {canSnooze && (
                  <MenuButton
                    icon={m.snoozed_until ? Undo2 : Clock}
                    label={m.snoozed_until ? 'Back to the inbox now' : 'Snooze'}
                    does={!!m.snoozed_until}
                    onClick={() => {
                      close()
                      snooze()
                    }}
                  />
                )}
              </>
            }
            person={
              <MenuButton
                icon={PanelRight}
                label="About this person"
                onClick={() => {
                  close()
                  onAbout()
                }}
              />
            }
          >
            <MenuButton
              icon={Mail}
              label={m.unread ? 'Mark as read' : 'Mark as unread'}
              onClick={() => {
                close()
                toggleUnread(ids)
              }}
            />
            {dark && body?.has_html && (
              <MenuButton
                icon={SunMoon}
                label={original ? 'Show in dark colors' : 'Show the original colors'}
                onClick={() => {
                  close()
                  onOriginal()
                }}
              />
            )}
            <div className="menu-sep" role="separator" />
            {canPlan() && role !== 'drafts' && (
              <MenuButton
                icon={CalendarPlus}
                label="Put in your calendar…"
                onClick={() => {
                  close()
                  planMail(m, body)
                }}
              />
            )}
            <MenuButton
              icon={MessageCircle}
              label="Send to a chat…"
              onClick={() => {
                close()
                void shareMail(m.id)
              }}
            />
            {(!web || (more && role !== 'junk')) && <div className="menu-sep" role="separator" />}
            {!web && !mine && role !== 'drafts' && (
              <MenuButton
                icon={Filter}
                label="Make a rule of this…"
                onClick={() => {
                  close()
                  openDialog({ type: 'mail-rule', rule: ruleFrom(m) })
                }}
              />
            )}
            {!web && m.list && (
              <MenuButton
                icon={Newspaper}
                label="Unsubscribe…"
                onClick={() => {
                  close()
                  void askLeave(m.id)
                }}
              />
            )}
            {(!web || more) && role !== 'junk' && (
              <MenuButton
                icon={ShieldAlert}
                label="Move to junk"
                onClick={() => {
                  close()
                  void moveMail(ids, { role: 'junk' })
                }}
              />
            )}
            {body && <AiItems help={help} talk={talk} close={close} />}
          </PhoneActions>
        )}
      </Popover>
    </div>
  )
}

/** The menu of a mail. On a phone it starts with what has no button in the bar there. */
function PhoneActions({
  on,
  answers,
  marks,
  person,
  move,
  remind,
  children,
}: {
  on: boolean
  answers: ReactNode
  marks: ReactNode
  person: ReactNode
  /** The folders and the days, which take the place of the menu. */
  move: ReactNode
  remind: ReactNode
  children: ReactNode
}) {
  const [view, setView] = useState<'move' | 'remind' | null>(null)
  if (!on) return <>{children}</>
  if (view)
    return (
      <div className={view === 'move' ? 'mail-move' : undefined}>
        <button
          type="button"
          className="menu-item menu-back"
          autoFocus
          onClick={() => setView(null)}
        >
          <ChevronLeft size={15} aria-hidden="true" />
          <span>{view === 'move' ? 'Move to a folder' : 'Remind me when nobody answers'}</span>
        </button>
        {view === 'move' ? move : remind}
      </div>
    )
  const opens = (to: 'move' | 'remind', Icon: LucideIcon, label: string) => (
    <button type="button" className="menu-item" onClick={() => setView(to)}>
      <Icon size={15} aria-hidden="true" />
      <span className="truncate">{label}</span>
      <ChevronRight size={14} className="menu-more" aria-hidden="true" />
    </button>
  )
  return (
    <>
      {answers}
      {marks}
      {remind && opens('remind', BellRing, 'Remind me when nobody answers')}
      {move && opens('move', FolderInput, 'Move to a folder')}
      {person}
      {children}
    </>
  )
}

/** Lets the AI service write a first answer. `close`: as a line of the menu that this closes. */
function PrepareTool({ id, close }: { id: string; close?: () => void }) {
  const busy = useAnswers((s) => s.busy.includes(id))
  const started = useStore((s) => s.mail.drafts.some((d) => d.replyTo === id))
  if (started || busy) return null
  if (close)
    return (
      <MenuButton
        icon={Sparkles}
        label="Prepare an answer"
        onClick={() => {
          close()
          void prepareAnswer(id)
        }}
      />
    )
  return (
    <button
      className="icon-btn"
      aria-label="Prepare an answer"
      title="Prepare an answer. This mail, its conversation and what you wrote this person before go to your AI service"
      onClick={() => void prepareAnswer(id)}
    >
      <Sparkles size={17} />
    </button>
  )
}

/** An answer to this mail that is there already, or on its way. */
function ReadyNote({ id }: { id: string }) {
  const busy = useAnswers((s) => s.busy.includes(id))
  const ready = useStore((s) => s.mail.drafts.find((d) => d.replyTo === id && isReadyAnswer(d))?.id)
  if (busy)
    return (
      <p className="mail-quiet" role="status">
        <span className="spinner" aria-hidden="true" />
        <span>Writing an answer…</span>
      </p>
    )
  if (!ready) return null
  return (
    <div className="mail-notice ready-note">
      <Sparkles size={16} aria-hidden="true" />
      <span>An answer is ready. You read and send it.</span>
      <button className="btn" onClick={() => useStore.getState().resumeMail(ready)}>
        See the answer
      </button>
    </div>
  )
}

function MenuButton({
  icon: Icon,
  label,
  does,
  onClick,
}: {
  icon: LucideIcon
  label: ReactNode
  /** Changes the mail right away, which a phone lets you feel. */
  does?: boolean
  onClick: () => void
}) {
  return (
    <button type="button" className="menu-item" onClick={onClick}>
      <Icon size={15} aria-hidden="true" /> <span className="truncate">{label}</span>
      {does && <Tick />}
    </button>
  )
}

/** "To you and 3 others"; a click shows every address, and a click on one the card of that person. */
function People({
  m,
  own,
  onAbout,
}: {
  m: MailMessage
  own: string
  onAbout: (who: MailAddress) => void
}) {
  const [open, setOpen] = useState(false)
  const { to = [], cc = [] } = m
  const all = [...to, ...cc]
  if (all.length === 0) return <span className="mail-to">No recipients shown</span>
  const name = (a: MailAddress): string =>
    `${a.email.toLowerCase() === own.toLowerCase() ? 'you' : personName(a)}`
  const each = (list: MailAddress[]): ReactNode =>
    list.map((a, i) => (
      <Fragment key={i}>
        {i > 0 && ', '}
        <PersonButton who={a} mail={m} onAbout={() => onAbout(a)}>
          <bdi>{formatAddress(a)}</bdi>
        </PersonButton>
      </Fragment>
    ))
  if (open)
    return (
      <dl className="mail-people">
        <dt>To</dt>
        <dd>{each(to)}</dd>
        {cc.length > 0 && (
          <>
            <dt>Cc</dt>
            <dd>{each(cc)}</dd>
          </>
        )}
      </dl>
    )
  const first = all.slice(0, 2).map(name).join(', ')
  const more = all.length - 2
  return (
    <button className="mail-to truncate" title="Show all addresses" onClick={() => setOpen(true)}>
      {more > 0 ? `To ${first} and ${more} more` : `To ${first}`}
    </button>
  )
}

/**
 * Gets the pictures inside a mail of a web mailbox once its text is there. `version` changes when
 * there are more of them, so that the text is shown again.
 */
function usePictures(id: string, body: MailBody | undefined): { busy: boolean; version: number } {
  const [done, setDone] = useState<string>()
  const hidden = !!body?.hidden_pictures
  useEffect(() => {
    // Once they are there nothing is hidden any more, and that must not stop the end of this.
    if (hidden)
      void useStore
        .getState()
        .loadMailPictures(id)
        .then(() => setDone(id))
  }, [id, hidden])
  return { busy: hidden && done !== id, version: done === id ? 1 : 0 }
}

/** The files of a mail in a web mailbox that cannot give them here. */
function PageFiles({
  files,
  label,
  onOpen,
}: {
  files: MailAttachment[]
  label: string
  onOpen: () => void
}) {
  return (
    <ul className="mail-files" aria-label="Files">
      {files.map((a, i) => (
        <li key={a.part || i}>
          <button className="mail-file" title={label} onClick={onOpen}>
            <FileIcon size={18} aria-hidden="true" />
            <span>
              <b className="truncate">
                <bdi>{a.name || 'File'}</bdi>
              </b>
              {a.size > 0 && <small>{formatFileSize(a.size)}</small>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}

/** Not the name of a part: those are numbers. */
const ALL = 'all'

function Files({
  id,
  title,
  files,
  web,
}: {
  id: string
  title: string
  files: MailAttachment[]
  web: boolean
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [broken, setBroken] = useState<string[]>([])

  const run = async (part: string, work: Promise<void>): Promise<void> => {
    setBusy(part)
    await work
    setBusy(null)
  }
  const save = (a: MailAttachment): void => void run(a.part, saveMailFile(id, a))

  return (
    <ul className="mail-files" aria-label="Files">
      {files.map((a) => {
        // A page works for every file, so there only for the one that somebody asks for.
        const picture = !web && PREVIEW.test(a.type)
        const url = getClient().mail.fileUrl(id, a.part)
        const text = (
          <>
            {picture && a.size <= MAX_PREVIEW && !broken.includes(a.part) ? (
              <img
                src={url}
                alt=""
                loading="lazy"
                draggable={false}
                onError={() => setBroken((b) => [...b, a.part])}
              />
            ) : (
              <FileIcon size={18} aria-hidden="true" />
            )}
            <span>
              <b className="truncate">
                <bdi>{a.name || 'File'}</bdi>
              </b>
              <small>{formatFileSize(a.size)}</small>
            </span>
          </>
        )
        return (
          <li key={a.part}>
            <button
              className="mail-file"
              title={canShow(a) ? 'Show' : 'Download'}
              disabled={busy === a.part}
              onClick={() => void run(a.part, openMailFile(id, a))}
            >
              {text}
            </button>
            <button
              className="icon-btn small"
              aria-label={`Send ${a.name || 'file'} to a chat`}
              title="Send to a chat"
              onClick={() => shareMailFile(id, a)}
            >
              <MessageCircle size={15} />
            </button>
            <button
              className="icon-btn small"
              aria-label={`Download ${a.name || 'file'}`}
              title="Download"
              disabled={busy === a.part}
              onClick={() => save(a)}
            >
              {busy === a.part ? <span className="spinner" /> : <Download size={15} />}
            </button>
          </li>
        )
      })}
      {files.length > 1 && (
        <li className="mail-files-all">
          <button
            type="button"
            className="btn"
            title="All files in one zip"
            disabled={busy !== null}
            onClick={() => void run(ALL, saveMailFiles(id, title, files))}
          >
            {busy === ALL ? (
              <span className="spinner" aria-hidden="true" />
            ) : (
              <Download size={15} aria-hidden="true" />
            )}
            Download all
          </button>
        </li>
      )}
    </ul>
  )
}
