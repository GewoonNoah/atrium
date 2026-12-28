import {
  ArrowDown,
  ArrowUp,
  BellRing,
  CalendarCheck,
  ChevronRight,
  Clock,
  ExternalLink,
  Files,
  Filter,
  Folder,
  FolderPlus,
  LogOut,
  Mails,
  Menu,
  MoreHorizontal,
  Newspaper,
  Pencil,
  PenLine,
  Plus,
  RefreshCw,
  SendHorizontal,
  Signature,
  Sparkles,
  Undo2,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { useShallow } from 'zustand/react/shallow'
import { getClient } from '@/api/session'
import type { Mailbox, MailRole } from '@/api/mail'
import { Popover } from '@/components/Popover'
import { useCompactMail, usePhone } from '@/hooks/useNarrow'
import { td } from '@/lib/i18n'
import { ALL_INBOXES, folderName, inAtrium, pageLabel, TOGETHER } from '@/lib/mail'
import { isReadyAnswer } from '@/lib/mailAnswers'
import { inboxHasFolders } from '@/lib/mailFolders'
import type { MailPageId } from '@/store/mail'
import { showMailKey } from '@/lib/mailKeys'
import { useStore } from '@/store'
import { ALL_TOGETHER, useFolders } from '@/store/mailFolders'
import { ContextMenu } from '../RowMenu'
import { errorMessage } from '../dialogs/kit'
import { BoxMark, boxProblem, boxStatus } from './BoxMark'
import { takeBack } from './compose'
import { fasterWay } from './faster'
import { isWebVersion } from '@/lib/web'
import { countText, ROLE_ICONS } from './folderIcons'
import { Folders, PinnedFolders } from './FolderTree'
import { useAnswers } from './ready'

function Count({ n }: { n: number }) {
  if (n <= 0) return null
  return (
    <span className="mail-count">
      <span aria-hidden="true">{countText(n)}</span>
      <span className="sr-only">{n} unread</span>
    </span>
  )
}

/** The arrow of a row is a part of its button, but it only opens and closes. */
const onChevron = (e: MouseEvent): boolean =>
  e.target instanceof Element && !!e.target.closest('.box-chevron')

/** The side bar of mail. A phone has no room for one: there it is behind the button of MailMenu. */
export function Mailboxes() {
  const hotkeys = useStore((s) => s.prefs.hotkeys)
  if (usePhone()) return null
  return (
    <nav className="mail-boxes" aria-label="Mailboxes">
      <header>
        <h1>Mail</h1>
        <button
          className="icon-btn small"
          aria-label="New mail"
          title={`New mail (${showMailKey('compose', hotkeys)})`}
          onClick={() => useStore.getState().startMail({})}
        >
          <PenLine size={16} />
        </button>
      </header>
      <BoxList />
    </nav>
  )
}

/** On a phone: the button that opens the mailboxes over the mail. Choosing a place closes them. */
export function MailMenu() {
  const phone = usePhone()
  // Today is also a page outside mail.
  const inMail = useStore((s) => s.view === 'mail')
  const trouble = useStore((s) => s.mail.boxes.some((b) => boxProblem(b, s.mail.web[b.id])))
  if (!phone || !inMail) return null
  return (
    <Popover
      align="start"
      label="Mailboxes"
      className="mail-menu"
      trigger={(p) => (
        <button className="icon-btn small mail-menu-btn" aria-label="Mailboxes" {...p}>
          <Menu size={20} aria-hidden="true" />
          {trouble && <span className="status-dot warn" role="img" aria-label="Needs you" />}
        </button>
      )}
    >
      {(close) => (
        <nav
          aria-label="Mailboxes"
          onClick={(e) => {
            // Rows that only open or close something stop the click before it gets here.
            if (e.target instanceof Element && e.target.closest('.box-row, .menu-item')) close()
          }}
        >
          <BoxList
            top={
              <button className="box-row" onClick={() => useStore.getState().startMail({})}>
                <span className="box-icon">
                  <PenLine size={16} aria-hidden="true" />
                </span>
                <span className="truncate">New mail</span>
              </button>
            }
          />
        </nav>
      )}
    </Popover>
  )
}

function BoxList({ top }: { top?: ReactNode }) {
  const boxes = useStore((s) => s.mail.boxes)
  const compact = useCompactMail()
  const place = useStore(
    useShallow((s) =>
      s.mail.page
        ? ([null, null, s.mail.page] as const)
        : ([s.mail.view.mailbox, s.mail.view.folder, null] as const),
    ),
  )
  const role = useStore((s) => (s.mail.page ? undefined : s.mail.view.role))
  const { openMail, patchMailbox, showToast } = useStore.getState()
  const [drag, setDrag] = useState<{ id: string; at: number } | null>(null)
  const [menu, setMenu] = useState<{ box: Mailbox; x: number; y: number } | null>(null)
  const total = boxes.reduce((n, b) => n + b.unread, 0)

  const move = (id: string, at: number): void => {
    const from = boxes.findIndex((b) => b.id === id)
    if (from < 0 || at < 0 || at >= boxes.length || at === from) return
    patchMailbox(id, { position: at }).catch((e: unknown) =>
      showToast(errorMessage(e), { tone: 'error' }),
    )
  }
  // The open folder has the mark, not its mailbox as well.
  const inPage = useStore((s) => !s.mail.page && !!s.mail.view.inPage)
  const inFolder = useStore((s) => {
    const id = s.mail.view.mailbox ?? ''
    const box = s.mail.boxes.find((b) => b.id === id)
    return inAtrium(box, s.mail.view)
      ? inboxHasFolders(s.mail.folders[id])
      : !!s.mail.web[id]?.folders?.some((f) => f.selected)
  })
  const searching = useStore((s) => !!s.mail.view.search)
  // The mailbox on the screen is the open one, until somebody closes it. The mail stays then.
  const here = place[2] ? null : (place[0] ?? ALL_TOGETHER)
  const shut = useFolders((s) => s.shut)
  const { setShut } = useFolders.getState()
  useEffect(() => {
    // Another place is on the screen: next time the mailbox opens again.
    if (shut !== null && shut !== here) useFolders.getState().setShut(null)
  }, [shut, here])
  const isOpen = (id: string): boolean => here === id && shut !== id
  /** Pressing a row first goes to its inbox. When that is where you are, it closes or opens. */
  const press = (id: string, atInbox: boolean, go: () => void): void => {
    if (here === id && shut === id) setShut(null)
    else if (here === id && atInbox) setShut(id)
    else go()
  }
  const allOpen = isOpen(ALL_TOGETHER)
  // While mail is dragged its mailbox shows its folders, to drop it in one.
  const target = useFolders((s) => s.drag?.mailbox)
  const over = (event: DragEvent<HTMLElement>, index: number): void => {
    if (!drag) return
    event.preventDefault()
    const box = event.currentTarget.getBoundingClientRect()
    const at = event.clientY > box.top + box.height / 2 ? index + 1 : index
    if (at !== drag.at) setDrag({ ...drag, at })
  }
  const drop = (): void => {
    if (!drag) return
    const from = boxes.findIndex((b) => b.id === drag.id)
    move(drag.id, drag.at > from ? drag.at - 1 : drag.at)
    setDrag(null)
  }

  return (
    <>
      <div className="mail-boxes-list scroll">
        {top}
        <PlaceRow page="today" icon={CalendarCheck} label="Today" />
        {boxes.length > 0 && (
          <button
            className="box-row"
            aria-current={(here === ALL_TOGETHER && (!role || !allOpen)) || undefined}
            aria-expanded={allOpen}
            onClick={(e) => {
              const atInbox = onChevron(e) || (!role && !searching)
              if (here === ALL_TOGETHER && (atInbox || !allOpen)) e.stopPropagation()
              press(ALL_TOGETHER, atInbox, () => openMail(ALL_INBOXES))
            }}
          >
            <span className="box-icon">
              <Mails size={16} aria-hidden="true" />
            </span>
            <span className="truncate">All inboxes</span>
            <ChevronRight
              className={`box-chevron${allOpen ? ' open' : ''}`}
              size={13}
              aria-hidden="true"
            />
            <Count n={total} />
          </button>
        )}
        {boxes.length > 0 && allOpen && <Together current={role} />}
        <ReadyRow />
        {!compact && <PinnedFolders />}
        <div onDrop={drop} onDragEnd={() => setDrag(null)}>
          {boxes.map((box, i) => (
            <div
              key={box.id}
              className={`box-item${drag?.id === box.id ? ' dragging' : ''}${
                drag?.at === i ? ' drop-before' : ''
              }${drag?.at === boxes.length && i === boxes.length - 1 ? ' drop-after' : ''}`}
              onDragOver={(e) => over(e, i)}
            >
              <BoxRow
                box={box}
                open={compact ? here === box.id : isOpen(box.id)}
                current={
                  here === box.id &&
                  (compact || !isOpen(box.id) || ((inPage || !place[1]) && !inFolder))
                }
                onPress={(chevron, go) => {
                  // Small windows have no folders here, so there is nothing to close.
                  if (compact) return go()
                  press(
                    box.id,
                    // With folders in it the inbox has a row of its own to go to.
                    chevron || (!searching && !inPage && (!place[1] || inFolder)),
                    go,
                  )
                }}
                onDrag={(e) => {
                  e.dataTransfer.effectAllowed = 'move'
                  e.dataTransfer.setData('text/x-atrium-mailbox', box.id)
                  setDrag({ id: box.id, at: i })
                }}
                onMenu={(x, y) => setMenu({ box, x, y })}
              />
              {!compact && ((isOpen(box.id) && !inPage) || target === box.id) && inAtrium(box) && (
                <Folders mailbox={box.id} current={place[0] === box.id ? place[1] : null} />
              )}
              {!compact && isOpen(box.id) && (inPage || !inAtrium(box)) && <WebFolders box={box} />}
            </div>
          ))}
        </div>
        <Unfinished />
      </div>
      <Places full={boxes.some((b) => b.kind === 'imap')} />
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={`Actions for ${menu.box.name}`}
          onClose={() => setMenu(null)}
        >
          <BoxMenu
            box={menu.box}
            at={boxes.findIndex((b) => b.id === menu.box.id)}
            count={boxes.length}
            onMove={move}
            close={() => setMenu(null)}
          />
        </ContextMenu>
      )}
    </>
  )
}

/** The same folder of all mailboxes in one list. */
function Together({ current }: { current?: MailRole }) {
  return (
    <ul className="box-folders together">
      {TOGETHER.map((role) => {
        const Icon = ROLE_ICONS[role]
        const label = folderName({ name: '', role })
        return (
          <li key={role} className="box-fold" style={{ '--depth': 0 } as CSSProperties}>
            <button
              className="box-row folder"
              title={label}
              aria-current={current === role || undefined}
              onClick={() => useStore.getState().openMail({ ...ALL_INBOXES, role })}
            >
              <Icon size={15} aria-hidden="true" />
              <span className="truncate">{label}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function PlaceRow({
  page,
  icon: Icon,
  label,
  count = 0,
  counted = '',
  warn,
}: {
  page: MailPageId
  icon: LucideIcon
  label: string
  count?: number
  /** The number with what it counts, for a screen reader. */
  counted?: string
  warn?: boolean
}) {
  const current = useStore((s) => s.mail.page === page)
  return (
    <button
      className={`box-row${page === 'today' || page === 'ready' ? '' : ' mail-place'}`}
      aria-current={current || undefined}
      onClick={() => useStore.getState().openMailPage(page)}
    >
      <span className="box-icon">
        <Icon size={16} aria-hidden="true" />
      </span>
      <span className="truncate">{label}</span>
      {warn && <span className="status-dot warn" role="img" aria-label="Needs you" />}
      {count > 0 && (
        <span className="mail-count">
          <span aria-hidden="true">{countText(count)}</span>
          <span className="sr-only">{counted}</span>
        </span>
      )}
    </button>
  )
}

/** Answers that wait to be read. Without any there is nothing to go to, unless they come by themselves. */
function ReadyRow() {
  const count = useStore((s) => s.mail.drafts.filter(isReadyAnswer).length)
  const show = useAnswers((s) => s.ahead || s.busy.length > 0)
  const here = useStore((s) => s.mail.page === 'ready')
  if (count === 0 && !show && !here) return null
  return (
    <PlaceRow
      page="ready"
      icon={Sparkles}
      label="Answers ready"
      count={count}
      counted={count === 1 ? '1 answer to read' : `${count} answers to read`}
    />
  )
}

/**
 * The places over all mailboxes and adding one, behind a row at the bottom that opens them upwards, so
 * it stays under the pointer. The ones with something in them say how much.
 */
function Places({ full }: { full: boolean }) {
  const [snoozed, planned, stuck, due] = useStore(
    useShallow((s) => {
      const o = s.mail.overview
      return [
        o?.snoozed.total ?? 0,
        o?.planned.length ?? 0,
        o?.planned.some((p) => p.state === 'failed' || p.state === 'unsure') ?? false,
        o?.waiting.due.length ?? 0,
      ] as const
    }),
  )
  const here = useStore((s) => s.mail.page)
  const opened = useFolders((s) => s.places)
  const list = useId()
  // One or two places take no more room than the row that would hide them.
  const folds = full || !isWebVersion
  const open = opened || !folds
  // The place that is on the screen keeps its row, so the mark is never gone.
  const show = (page: MailPageId): boolean => open || here === page
  return (
    <div className="box-places">
      <div className="box-places-list scroll" id={list}>
        {show('snoozed') && (
          <PlaceRow
            page="snoozed"
            icon={Clock}
            label="Snoozed"
            count={snoozed}
            counted={snoozed === 1 ? '1 mail' : `${snoozed} mails`}
          />
        )}
        {(full || planned > 0) && show('outbox') && (
          <PlaceRow
            page="outbox"
            icon={SendHorizontal}
            label="Outbox"
            count={planned}
            counted={planned === 1 ? '1 mail' : `${planned} mails`}
            warn={stuck}
          />
        )}
        {full && (
          <>
            {show('waiting') && (
              <PlaceRow
                page="waiting"
                icon={BellRing}
                label="No answer yet"
                count={due}
                counted={`${due} without an answer`}
              />
            )}
            {show('files') && <PlaceRow page="files" icon={Files} label="Files" />}
            {show('newsletters') && (
              <PlaceRow page="newsletters" icon={Newspaper} label="Newsletters" />
            )}
            {show('rules') && <PlaceRow page="rules" icon={Filter} label="Rules" />}
            {show('texts') && <PlaceRow page="texts" icon={Signature} label="Templates" />}
          </>
        )}
        {open && !isWebVersion && (
          <button
            className="box-row mail-place"
            onClick={() => useStore.getState().openDialog({ type: 'mail-add' })}
          >
            <span className="box-icon">
              <Plus size={16} aria-hidden="true" />
            </span>
            <span className="truncate">Add mailbox</span>
          </button>
        )}
      </div>
      {folds && (
        <button
          className="box-row mail-place"
          aria-expanded={open}
          aria-controls={list}
          onClick={(e) => {
            e.stopPropagation()
            useFolders.getState().setPlaces(!opened)
          }}
        >
          <span className="box-icon">
            <MoreHorizontal size={16} aria-hidden="true" />
          </span>
          <span className="truncate">More</span>
          {!open && stuck && here !== 'outbox' && (
            <span className="status-dot warn" role="img" aria-label="Needs you" />
          )}
          <ChevronRight
            className={`box-chevron${open ? ' open' : ''}`}
            size={13}
            aria-hidden="true"
          />
          {!open && due > 0 && here !== 'waiting' && (
            <span className="mail-count" title={`${due} without an answer`}>
              <span aria-hidden="true">{countText(due)}</span>
              <span className="sr-only">{`${due} without an answer`}</span>
            </span>
          )}
        </button>
      )}
    </div>
  )
}

const POINT_MS = 80

function BoxRow({
  box,
  open,
  current,
  onPress,
  onDrag,
  onMenu,
}: {
  box: Mailbox
  open: boolean
  current: boolean
  /** With what brings its mail on the screen. */
  onPress: (chevron: boolean, go: () => void) => void
  onDrag: (event: DragEvent) => void
  onMenu: (x: number, y: number) => void
}) {
  const web = useStore((s) => s.mail.web[box.id])
  // The row of the inbox right below says the same number.
  const counted = useStore(
    (s) => open && inAtrium(box, s.mail.view) && inboxHasFolders(s.mail.folders[box.id]),
  )
  const folders = inAtrium(box) || !!web?.folders?.length
  const problem = boxProblem(box, web)
  const busy = box.state === 'connecting' || web?.status === 'loading'
  const pointing = useRef<ReturnType<typeof setTimeout>>(undefined)
  const pointAway = (): void => clearTimeout(pointing.current)
  useEffect(() => pointAway, [])
  return (
    <button
      className="box-row"
      draggable
      aria-current={current || undefined}
      aria-expanded={folders ? open : undefined}
      title={`${box.email} · ${boxStatus(box, web)}`}
      onPointerEnter={() => {
        // Not for a pointer that only passes by.
        if (box.kind === 'web')
          pointing.current = setTimeout(() => window.atrium?.mailWebSoon?.(box.id), POINT_MS)
      }}
      onPointerLeave={pointAway}
      onDragStart={onDrag}
      onClick={(e) => {
        const signedOut = web?.status === 'signed_out'
        const go = (): void =>
          signedOut
            ? useStore.getState().openMailboxPage(box.id)
            : useStore.getState().openMail({ mailbox: box.id, folder: null })
        const chevron = onChevron(e)
        if (folders && (chevron || !signedOut)) onPress(chevron, go)
        else go()
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        onMenu(e.clientX, e.clientY)
      }}
      onKeyDown={(e) => {
        if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return
        e.preventDefault()
        const at = e.currentTarget.getBoundingClientRect()
        onMenu(at.left + 40, at.bottom)
      }}
    >
      <BoxMark box={box} />
      <span className="box-name">
        <bdi className="truncate">{box.name}</bdi>
        {problem && <span className="box-problem truncate">{problem}</span>}
      </span>
      {busy && <span className="status-dot syncing" aria-hidden="true" />}
      {problem && <span className="status-dot warn" aria-hidden="true" />}
      {folders && (
        <ChevronRight
          className={`box-chevron${open ? ' open' : ''}`}
          size={13}
          aria-hidden="true"
        />
      )}
      {!counted && <Count n={box.unread} />}
    </button>
  )
}

const WEB_ROLES: [RegExp, MailRole][] = [
  [/^(inbox|postvak in|posteingang|boîte de réception|bandeja de entrada)\b/i, 'inbox'],
  [/^(sent|verzonden|gesendet|envoy|enviad)/i, 'sent'],
  [/^(drafts?|concepten|entw[uü]rfe|brouillons|borradores)/i, 'drafts'],
  [/^(archive|archief|archiv|archiv[eo])/i, 'archive'],
  [/^(junk|spam|ongewenst|unerw|indésirable|correo no deseado)/i, 'junk'],
  [
    /^(deleted|trash|prullenbak|verwijderd|gelöscht|papierkorb|supprimé|elementos eliminados)/i,
    'trash',
  ],
]

/** Some mailboxes have dozens of folders; the first ones are what people use. */
const FOLDERS_SHOWN = 10
/** From here on looking for a name is faster than scrolling. */
const FIND_FROM = 25

/** The folders of a web mailbox as its page shows them. Pressing one opens it in the page. */
function WebFolders({ box }: { box: Mailbox }) {
  const folders = useStore((s) => s.mail.web[box.id]?.folders)
  const [all, setAll] = useState(false)
  const [find, setFind] = useState('')
  if (!folders?.length) return null
  const top = folders.filter((f) => f.depth === 0).length
  // One more than fits is shown too: a button in its place would say less.
  const long = top > FOLDERS_SHOWN + 1
  const words = find.trim().toLowerCase()
  let n = 0
  const shown = folders.filter((f) => {
    if (f.depth === 0) n += 1
    if (words) return f.name.toLowerCase().includes(words)
    // The folders inside one go with it.
    return all || !long || n <= FOLDERS_SHOWN || f.selected
  })
  const change = (key: string, how: 'open' | 'expand' | 'collapse'): void => {
    void window.atrium?.mailWebFolder?.(box.id, key, how)
  }
  return (
    <ul className="box-folders">
      {(folders.length >= FIND_FROM || find) && (
        <li>
          <input
            className="input box-find"
            type="search"
            aria-label="Find a folder"
            placeholder="Find a folder"
            value={find}
            onChange={(e) => setFind(e.target.value)}
          />
        </li>
      )}
      {shown.map((f) => {
        const role = WEB_ROLES.find(([pattern]) => pattern.test(f.name))?.[1]
        const Icon = role && f.depth === 0 ? ROLE_ICONS[role] : Folder
        const depth = words ? 0 : Math.min(f.depth, 6)
        return (
          <li key={f.key} className="box-fold" style={{ '--depth': depth } as CSSProperties}>
            {f.open !== undefined && !words && (
              <button
                className="box-fold-toggle"
                aria-expanded={f.open}
                aria-label={`Folders in ${f.name}`}
                onClick={() => change(f.key, f.open ? 'collapse' : 'expand')}
              >
                <ChevronRight size={13} className={f.open ? 'open' : undefined} aria-hidden />
              </button>
            )}
            <button
              className="box-row folder"
              aria-current={f.selected || undefined}
              title={f.depth ? f.key : undefined}
              onClick={() => change(f.key, 'open')}
            >
              <Icon size={15} aria-hidden="true" />
              <span className="truncate">
                <bdi>{td(f.name)}</bdi>
              </span>
              {f.unread > 0 && role !== 'drafts' && (
                <span className="mail-count">{countText(f.unread)}</span>
              )}
            </button>
          </li>
        )
      })}
      {long && !words && (
        <li>
          <button
            className="box-row folder more"
            aria-expanded={all}
            onClick={() => setAll((v) => !v)}
          >
            <ChevronRight size={14} className={all ? 'up' : 'down'} aria-hidden="true" />
            <span className="truncate">{all ? 'Fewer folders' : `Show all ${top} folders`}</span>
          </button>
        </li>
      )}
    </ul>
  )
}

/** Mail that was started here and is not sent, and mail that can still be taken back. */
function Unfinished() {
  // As one text, so typing in the composer does not render this for every letter.
  const raw = useStore((s) =>
    JSON.stringify(
      s.mail.drafts
        .filter((d) => d.id !== s.mail.composing && !isReadyAnswer(d))
        .map((d) => [
          d.id,
          d.state,
          d.subject || d.to[0]?.name || d.to[0]?.email || '',
          !!d.problem,
        ]),
    ),
  )
  const list = useMemo(() => JSON.parse(raw) as [string, string, string, boolean][], [raw])
  if (list.length === 0) return null
  return (
    <div className="box-unfinished">
      <span className="section-label">Not sent yet</span>
      {list.map(([id, state, title, problem]) => (
        <button
          key={id}
          className="box-row folder"
          disabled={state === 'sending'}
          title={state === 'held' ? 'Take back' : undefined}
          onClick={() => (state === 'held' ? takeBack(id) : useStore.getState().resumeMail(id))}
        >
          {state === 'held' ? (
            <Undo2 size={14} aria-hidden="true" />
          ) : (
            <PenLine size={14} aria-hidden="true" />
          )}
          <span className="truncate">{title || 'No subject'}</span>
          {state !== 'writing' && <span className="box-hint">Sending…</span>}
          {problem && <span className="status-dot warn" aria-label="Not sent" />}
        </button>
      ))}
    </div>
  )
}

function BoxMenu({
  box,
  at,
  count,
  onMove,
  close,
}: {
  box: Mailbox
  at: number
  count: number
  onMove: (id: string, at: number) => void
  close: () => void
}) {
  const { openDialog, showToast, mail } = useStore.getState()
  const item = (Icon: LucideIcon, label: string, run: () => void, disabled = false) => (
    <button
      type="button"
      className="menu-item"
      disabled={disabled}
      onClick={() => {
        close()
        run()
      }}
    >
      <Icon size={15} aria-hidden="true" /> <span>{label}</span>
    </button>
  )
  return (
    <>
      {item(Pencil, 'Edit mailbox…', () => openDialog({ type: 'mail-edit', id: box.id }))}
      {box.kind === 'web' &&
        inAtrium(box) &&
        item(ExternalLink, pageLabel(box), () => useStore.getState().openMailboxPage(box.id))}
      {box.kind === 'imap'
        ? item(RefreshCw, 'Connect again', () => {
            getClient()
              .mail.reconnect(box.id)
              .catch((e: unknown) => showToast(errorMessage(e), { tone: 'error' }))
          })
        : window.atrium?.mailWebSignOut && item(LogOut, 'Sign out…', () => confirmWebSignOut(box))}
      {box.kind === 'imap' &&
        item(FolderPlus, 'New folder…', () => openDialog({ type: 'mail-folder', mailbox: box.id }))}
      {!isWebVersion &&
        fasterWay(box, mail.boxes) &&
        item(Zap, 'Faster, in Atrium itself…', () =>
          openDialog({ type: 'mail-add', instead: box.id }),
        )}
      {item(Signature, 'Signature…', () => useStore.getState().openMailPage('texts'))}
      <div className="menu-sep" role="separator" />
      {item(ArrowUp, 'Move up', () => onMove(box.id, at - 1), at <= 0)}
      {item(ArrowDown, 'Move down', () => onMove(box.id, at + 1), at >= count - 1)}
    </>
  )
}

export function confirmWebSignOut(box: Mailbox): void {
  const shared = useStore
    .getState()
    .mail.boxes.filter(
      (b) => b.id !== box.id && (b.session_of || b.id) === (box.session_of || box.id),
    )
  useStore.getState().openDialog({
    type: 'confirm',
    title: `Sign out of ${box.name}?`,
    text:
      shared.length > 0
        ? `Atrium forgets this sign-in on this computer. ${shared.map((b) => b.name).join(', ')} uses the same one. The mailbox stays in the list.`
        : 'Atrium forgets this sign-in on this computer. The mailbox stays in the list.',
    action: 'Sign out',
    run: async () => {
      await window.atrium?.mailWebSignOut?.(box.session_of || box.id)
      // Without the sign-in nobody can see here what is in it either.
      const { mail } = getClient()
      await Promise.all([box, ...shared].map((b) => mail.forgetRecent(b.id).catch(() => undefined)))
    },
  })
}
