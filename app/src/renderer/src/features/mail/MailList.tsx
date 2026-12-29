import { Tick } from '@/components/Tick'
import {
  Archive,
  Check,
  Clock,
  ExternalLink,
  Mail,
  MailOpen,
  Paperclip,
  PenLine,
  RefreshCw,
  Reply,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react'
import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react'
import { Virtualizer, type VirtualizerHandle } from 'virtua'
import { useShallow } from 'zustand/react/shallow'
import type { Mailbox, MailMessage } from '@/api/mail'
import type { MailWebState } from '@shared/ipc'
import { useNow } from '@/hooks/useNow'
import { useCompactMail, usePhone } from '@/hooks/useNarrow'
import { usePullToRefresh } from '@/hooks/usePullToRefresh'
import { haptic } from '@/lib/haptics'
import { hasMod, isComposing, isTypingTarget } from '@/lib/keys'
import {
  folderName,
  pageDoesMore,
  pageLabel,
  personName,
  viewKey,
  type MailFilter,
} from '@/lib/mail'
import { folderLabel } from '@/lib/mailFolders'
import { showMailKey } from '@/lib/mailKeys'
import { formatRelative } from '@/lib/time'
import { td } from '@/lib/i18n'
import { useStore } from '@/store'
import { useFolders } from '@/store/mailFolders'
import { BackToBoxes } from './BackToBoxes'
import { BoxMark, BoxTag } from './BoxMark'
import { CodeChip } from './CodeChip'
import { FolderPicker } from './FolderTree'
import { toggleUnread } from './keys'
import { useSwipeActions } from '../SwipeActions'
import { mailSwipe } from './keys'
import { askSnooze } from './later'
import { MailMenu } from './MailMenu'
import { MoveMenu } from './MoveMenu'
import { mailboxOf } from './role'
import { ContextMenu } from '../RowMenu'
import { MailFace } from './MailFace'
import { signInAtBox } from './signIn'

const FILTERS: { id: MailFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
  { id: 'starred', label: 'Starred' },
  { id: 'files', label: 'With files' },
]

const ROW = 80
const COMPACT_ROW = 58
/** How far from the end the next page is asked for. */
const AHEAD = 900
/** How long the button to check for mail turns at least. */
const CHECK_SHOWN_MS = 600

export function MailList() {
  const list = useStore((s) => s.mail.lists[s.mail.showing])
  const view = useStore((s) => s.mail.view)
  const box = useStore((s) => s.mail.boxes.find((b) => b.id === view.mailbox))
  const folderKey = viewKey({ ...view, filter: 'all', search: '' })
  const reading = useStore((s) => s.mail.reading === folderKey)
  const problem = useStore((s) =>
    s.mail.refreshProblem?.key === folderKey ? s.mail.refreshProblem.message : null,
  )
  const [asked, setAsked] = useState(false)
  const [menu, setMenu] = useState<{ ids: readonly string[]; x: number; y: number } | null>(null)
  const onMenu = useCallback((id: string, x: number, y: number) => {
    const { selected } = useStore.getState().mail
    setMenu({ ids: selected.includes(id) ? selected : [id], x, y })
  }, [])
  const checking = reading || asked
  const compactMail = useCompactMail()
  const cursorId = useStore((s) => s.mail.cursorId)
  const openId = useStore((s) => s.mail.openId)
  const selecting = useStore((s) => s.mail.selected.length > 0)
  const compact = useStore((s) => s.prefs.compact)
  const title = useStore((s) => {
    if (!box) return view.role ? folderName({ name: '', role: view.role }) : 'All inboxes'
    const folder = s.mail.folders[box.id]?.find((f) => f.id === view.folder)
    return folder && folder.role !== 'inbox' ? folderLabel(folder) : box.name
  })
  const path = useStore((s) =>
    view.folder
      ? s.mail.folders[view.mailbox ?? '']?.find((f) => f.id === view.folder)?.name
      : undefined,
  )
  // Mail of Gmail on the web has no stars here, so without another mailbox there is nothing to show.
  const stars = useStore((s) => view.filter === 'starred' || s.mail.boxes.some(pageDoesMore))
  const { setMailFilter, loadMailList, loadMoreMail } = useStore.getState()
  const phone = usePhone()
  const handle = useRef<VirtualizerHandle>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const pullMark = useRef<HTMLDivElement>(null)
  const [topHeight, setTopHeight] = useState(0)
  const ids = list?.ids ?? []
  const count = ids.length

  const at = cursorId ? ids.indexOf(cursorId) : -1
  useEffect(() => {
    if (at < 0) return
    handle.current?.scrollToIndex(at, { align: 'nearest' })
    // Focus follows the mark, so Enter opens that mail and not the button used before.
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement
      if (isTypingTarget(active) || active?.closest('.dialog, .menu, .mail-composer')) return
      document
        .querySelector<HTMLElement>(`[data-mail="${CSS.escape(cursorId ?? '')}"]`)
        ?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [at, cursorId])

  // A new list starts at the top.
  const place = viewKey(view)
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0
  }, [place])

  // The list has to know how much is above its first mail.
  const measureTop = useCallback((el: HTMLDivElement) => {
    const measure = (): void => setTopHeight(el.offsetHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => {
      observer.disconnect()
      setTopHeight(0)
    }
  }, [])

  // A quick answer still shows that something happened.
  const check = async (): Promise<void> => {
    setAsked(true)
    await Promise.all([loadMailList(), new Promise((done) => setTimeout(done, CHECK_SHOWN_MS))])
    setAsked(false)
  }
  usePullToRefresh(scroller, pullMark, () => {
    if (!checking) void check()
  })

  const onScroll = (offset: number): void => {
    const h = handle.current
    if (h && offset > 0 && offset + h.viewportSize > h.scrollSize - AHEAD) void loadMoreMail()
  }

  const focusId = at >= 0 ? cursorId : openId && ids.includes(openId) ? openId : (ids[0] ?? null)
  const searching = view.search.trim() !== ''
  const fetching = useMissingMail(list?.status === 'ready' && count === 0)
  const busy = reading || fetching

  const top = (
    <>
      <div className="inbox-head">
        <div className="inbox-title">
          <BackToBoxes />
          {box && compactMail && !phone && (
            <FolderPicker key={box.id} box={box} current={view.folder} />
          )}
          <h1 className="truncate" title={path}>
            {title}
          </h1>
          {box?.kind === 'web' && (
            <button
              className="icon-btn small"
              aria-label={pageLabel(box)}
              title={pageLabel(box)}
              onClick={() => useStore.getState().openMailboxPage(box.id)}
            >
              <ExternalLink size={16} aria-hidden="true" />
            </button>
          )}
          <button
            className="icon-btn small"
            aria-label="Check for new mail"
            title="Check for new mail"
            disabled={checking}
            aria-busy={checking}
            onClick={() => void check()}
          >
            {checking ? <span className="spinner" aria-hidden="true" /> : <RefreshCw size={15} />}
          </button>
          {phone && (
            <button
              className="icon-btn small"
              aria-label="New mail"
              onClick={() => useStore.getState().startMail({})}
            >
              <PenLine size={17} aria-hidden="true" />
            </button>
          )}
        </div>
        <SearchField />
        {selecting ? (
          !phone && <SelectionBar />
        ) : (
          <div className="tabs" role="group" aria-label="Show">
            <div className="tabs-row">
              {FILTERS.filter((f) => f.id !== 'starred' || stars).map((f) => (
                <button
                  key={f.id}
                  aria-label={f.label}
                  title={f.label}
                  aria-pressed={view.filter === f.id}
                  onClick={() => setMailFilter(f.id)}
                >
                  {f.id === 'files' ? <Paperclip size={15} aria-hidden="true" /> : f.label}
                  <Tick />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      {searching && <ServerSearch />}
      {problem && !busy && list?.status === 'ready' && (
        <div className="mail-refresh-problem" role="status">
          <span>{td(problem)}</span>
          <button className="link-btn" onClick={() => void loadMailList()}>
            Try again
          </button>
          {box && (
            <button
              className="link-btn"
              onClick={() => useStore.getState().openMailboxPage(box.id)}
            >
              {pageLabel(box)}
            </button>
          )}
        </div>
      )}
    </>
  )

  return (
    <section className="inbox mail-list" aria-label={path}>
      {!phone && top}
      {/* What you can do with the selection stays in sight, also far down the list. */}
      {phone && selecting && (
        <div className="inbox-head">
          <SelectionBar />
        </div>
      )}
      <div className="inbox-list mail-rows scroll" ref={scroller}>
        <div className="mail-pull" ref={pullMark} aria-hidden="true">
          <RefreshCw size={18} />
        </div>
        {/* On a phone it scrolls away with the mail, which leaves more room for that. */}
        {phone && (
          <div className="mail-list-top" ref={measureTop}>
            {top}
          </div>
        )}
        {(!list || (count === 0 && (list.status === 'loading' || busy))) && <Skeleton />}
        {list?.status === 'error' && (
          <div className="empty">
            <h2>Could not load your mail</h2>
            <button className="btn" onClick={() => void loadMailList()}>
              Try again
            </button>
          </div>
        )}
        {list?.status === 'ready' && count === 0 && !busy && !problem && (
          <Empty searching={searching} />
        )}
        {count > 0 && (
          <Virtualizer
            ref={handle}
            scrollRef={scroller}
            startMargin={topHeight}
            itemSize={compact ? COMPACT_ROW : ROW}
            onScroll={onScroll}
          >
            {ids.map((id) => (
              <Row
                key={id}
                id={id}
                tabbable={id === focusId}
                mixed={!view.mailbox}
                onMenu={onMenu}
              />
            ))}
            <End key="end" />
          </Virtualizer>
        )}
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label="Actions for this mail"
          onClose={() => setMenu(null)}
        >
          <MailMenu ids={menu.ids} close={() => setMenu(null)} />
        </ContextMenu>
      )}
    </section>
  )
}

/** Below the last mail: more from this computer, then from the server. */
function End() {
  const state = useStore((s) => {
    const list = s.mail.lists[s.mail.showing]
    if (!list || list.loadingMore) return 'busy'
    if (list.more) return 'more'
    if (s.mail.view.search.trim()) return 'none'
    if (s.mail.boxes.some((b) => b.id === s.mail.view.mailbox && b.kind === 'web')) return 'none'
    return list.complete ? 'complete' : 'older'
  })
  const { loadMoreMail } = useStore.getState()
  if (state === 'none') return null
  return (
    <div className="mail-end">
      {state === 'busy' ? (
        <span className="spinner" role="status" aria-label="Getting more mail" />
      ) : state === 'complete' ? (
        'That is everything'
      ) : (
        <button className="btn" onClick={() => void loadMoreMail()}>
          {state === 'more' ? 'Show more' : 'Get older mail'}
        </button>
      )}
    </div>
  )
}

/** Whether somebody has to sign in or give a new password first. */
const locked = (b: Mailbox, web?: MailWebState): boolean =>
  b.state === 'needs_password' || web?.status === 'signed_out'

/** Mailboxes that have mail or need a sign-in while nothing of them is in the list. */
function useWaitingBoxes(): Mailbox[] {
  return useStore(
    useShallow((s) =>
      s.mail.boxes.filter(
        (b) =>
          (!s.mail.view.mailbox || s.mail.view.mailbox === b.id) &&
          (locked(b, s.mail.web[b.id]) ||
            (b.kind === 'web' && b.unread > 0 && !s.mail.view.role && !s.mail.view.folder)),
      ),
    ),
  )
}

/** The pages mostly answer within seconds. After this the mailboxes themselves are the way on. */
const FETCH_MS = 20_000

/**
 * A web mailbox can count new mail before any of it is in the list. When the list is empty, this gets
 * that mail right away. True while it is on its way.
 */
function useMissingMail(empty: boolean): boolean {
  const wanted = useStore(({ mail: { view, boxes, web, webSettings } }) => {
    if (
      !empty ||
      view.mailbox ||
      view.role ||
      view.search.trim() ||
      (view.filter !== 'all' && view.filter !== 'unread')
    )
      return ''
    // Who chose "Never" wants no pages that open by themselves.
    if (webSettings.checkMinutes <= 0) return ''
    return boxes
      .filter((b) => b.kind === 'web' && b.unread > 0 && !locked(b, web[b.id]))
      .map((b) => `${b.id} ${b.unread}`)
      .join('\n')
  })
  const [done, setDone] = useState('')
  useEffect(() => {
    if (!wanted) return
    let here = true
    const stop = (): void => {
      if (here) setDone(wanted)
    }
    const timer = setTimeout(stop, FETCH_MS)
    const ids = wanted.split('\n').map((line) => line.split(' ')[0] ?? '')
    void useStore.getState().fetchWebMail(ids).finally(stop)
    return () => {
      here = false
      clearTimeout(timer)
    }
  }, [wanted])
  return wanted !== '' && done !== wanted
}

function Empty({ searching }: { searching: boolean }) {
  const waiting = useWaitingBoxes()
  const web = useStore((s) => s.mail.web)
  const servers = useStore((s) =>
    s.mail.boxes.some(
      (b) => b.kind === 'imap' && (!s.mail.view.mailbox || s.mail.view.mailbox === b.id),
    ),
  )
  const filter = useStore((s) => s.mail.view.filter)
  const older = useStore((s) => {
    const list = s.mail.lists[s.mail.showing]
    return !!list && !list.complete && !list.loadingMore
  })
  const [title, text] = searching
    ? ['Nothing found', 'Older mail can still be on the server. Try fewer words.']
    : filter === 'unread'
      ? ['Nothing unread', 'You are up to date.']
      : filter === 'starred'
        ? ['No stars yet', 'Press S on a mail to find it back here.']
        : filter === 'files'
          ? ['No mail with attachments', '']
          : ['No mail here', 'New mail shows up by itself.']
  if (!searching && filter === 'all' && waiting.length > 0) {
    const signIn = waiting.some((b) => locked(b, web[b.id]))
    return (
      <div className="empty">
        <h2>{signIn ? 'Sign in to see your mail' : 'There is new mail in a mailbox'}</h2>
        <p>
          {signIn
            ? 'You do this once for each mailbox.'
            : 'Open it, and its newest mail shows here too.'}
        </p>
        <div className="mail-waiting">
          {waiting.map((b) => (
            <button
              key={b.id}
              className="box-row"
              onClick={() =>
                locked(b, web[b.id])
                  ? signInAtBox(b)
                  : useStore.getState().openMail({ mailbox: b.id, folder: null })
              }
            >
              <BoxMark box={b} />
              <span className="truncate">
                <bdi>{b.name}</bdi>
              </span>
              <span className="mail-waiting-go">{locked(b, web[b.id]) ? 'Sign in' : 'Open'}</span>
            </button>
          ))}
        </div>
      </div>
    )
  }
  return (
    <div className="empty">
      <h2>{title}</h2>
      {text && <p>{text}</p>}
      {!searching && filter !== 'unread' && older && servers && (
        <button className="btn" onClick={() => void useStore.getState().loadMoreMail()}>
          Get older mail
        </button>
      )}
    </div>
  )
}

const SEARCH_DELAY_MS = 80

function SearchField() {
  const search = useStore((s) => s.mail.view.search)
  const hotkeys = useStore((s) => s.prefs.hotkeys)
  const { setMailSearch, searchMailServers } = useStore.getState()
  const [text, setText] = useState(search)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => setText(search), [search])
  useEffect(() => () => clearTimeout(timer.current), [])
  const find = (value: string): void => {
    setText(value)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setMailSearch(value), value.trim() ? SEARCH_DELAY_MS : 0)
  }
  return (
    <div className="inbox-search mail-search">
      <Search size={15} aria-hidden="true" />
      <input
        data-mail-search
        type="text"
        value={text}
        placeholder="Search mail"
        aria-label="Search mail"
        title={
          'You can also use from:noor, to:me, subject:offer, after:2026-01-31, before:2026-03-01, has:file and "exact words"'
        }
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => find(e.target.value)}
        onKeyDown={(e) => {
          if (isComposing(e.nativeEvent)) return
          if (e.key === 'Escape') {
            e.stopPropagation()
            if (text) find('')
            else e.currentTarget.blur()
          } else if (e.key === 'Enter' && text.trim()) {
            clearTimeout(timer.current)
            setMailSearch(text)
            void searchMailServers()
          } else if (e.key === 'ArrowDown') {
            e.preventDefault()
            e.currentTarget.blur()
            useStore.getState().moveMailCursor(1)
          }
        }}
      />
      {text ? (
        <button
          className="icon-btn small"
          aria-label="Clear search"
          onClick={(e) => {
            find('')
            e.currentTarget.parentElement?.querySelector('input')?.focus()
          }}
        >
          <X size={14} />
        </button>
      ) : (
        <span className="kbd" aria-hidden="true">
          {showMailKey('search', hotkeys)}
        </span>
      )}
    </div>
  )
}

function ServerSearch() {
  const state = useStore((s) =>
    s.mail.server?.key === viewKey(s.mail.view) ? (s.mail.server.busy ? 'busy' : 'done') : null,
  )
  const missed = useStore((s) => s.mail.server?.missed) ?? []
  return (
    <div className="mail-server" role="status">
      {state === 'busy' ? (
        <>
          <span className="spinner" aria-hidden="true" /> Searching on the server…
        </>
      ) : state === 'done' ? (
        missed.length > 0 ? (
          <span title={missed.map((m) => `${m.name}: ${td(m.error)}`).join('\n')}>
            {`Not everything was searched: ${missed.map((m) => m.name).join(', ')}`}
          </span>
        ) : (
          'Also searched on the server'
        )
      ) : (
        <button className="link-btn" onClick={() => void useStore.getState().searchMailServers()}>
          Also search on the server
        </button>
      )}
    </div>
  )
}

/** What hangs on the pointer while mail is dragged. */
function dragLabel(text: string): HTMLElement {
  const el = document.createElement('div')
  el.className = 'mail-drag'
  el.textContent = text
  document.body.append(el)
  // The browser takes a picture of it right after this.
  setTimeout(() => el.remove())
  return el
}

function dragMail(e: DragEvent, id: string, subject: string): void {
  const s = useStore.getState()
  const { selected } = s.mail
  const ids = selected.includes(id) ? selected : [id]
  const mailbox = mailboxOf(ids)
  e.dataTransfer.effectAllowed = 'move'
  e.dataTransfer.setData('text/x-atrium-mail', ids.join('\n'))
  e.dataTransfer.setDragImage(
    dragLabel(ids.length === 1 ? subject : `${ids.length} mails`),
    -12,
    -8,
  )
  if (mailbox && !s.mail.folders[mailbox]) void s.loadMailFolders(mailbox)
  // Folders that come up at this very moment would end the drag.
  setTimeout(() => useFolders.getState().setDrag({ ids, mailbox }))
}

function SelectionBar() {
  const selected = useStore((s) => s.mail.selected)
  const unread = useStore((s) => s.mail.selected.some((id) => s.mail.messages[id]?.unread))
  const all = useStore((s) => s.mail.lists[s.mail.showing]?.ids ?? selected)
  // A folder is of one mailbox, so mail of several has no folder to go to.
  const mailbox = useStore((s) => mailboxOf(s.mail.selected))
  const { moveMail, clearMailSelection } = useStore.getState()
  const readLabel = unread ? 'Mark as read' : 'Mark as unread'
  return (
    <div className="select-bar" role="toolbar" aria-label="Selected mail">
      <span role="status">{selected.length} selected</span>
      {selected.length < all.length && (
        <button
          className="link-btn"
          onClick={() => useStore.setState((s) => ({ mail: { ...s.mail, selected: all } }))}
        >
          All
          <Tick />
        </button>
      )}
      <button
        className="icon-btn small"
        aria-label={readLabel}
        title={readLabel}
        onClick={() => toggleUnread(selected)}
      >
        {unread ? <MailOpen size={16} /> : <Mail size={16} />}
        <Tick />
      </button>
      <button
        className="icon-btn small"
        aria-label="Snooze"
        title="Snooze"
        onClick={() => askSnooze(selected)}
      >
        <Clock size={16} />
      </button>
      <button
        className="icon-btn small"
        aria-label="Archive"
        title="Archive"
        onClick={() => void moveMail(selected, { role: 'archive' })}
      >
        <Archive size={16} />
        <Tick />
      </button>
      {mailbox && <MoveMenu ids={selected} mailbox={mailbox} small />}
      <button
        className="icon-btn small"
        aria-label="Move to the trash"
        title="Move to the trash"
        onClick={() => void moveMail(selected, { role: 'trash' })}
      >
        <Trash2 size={16} />
        <Tick />
      </button>
      <button
        className="icon-btn small"
        aria-label="Clear selection"
        title="Clear selection (Esc)"
        onClick={clearMailSelection}
      >
        <X size={16} />
      </button>
    </div>
  )
}

const isOwn = (m: MailMessage, box: Mailbox | undefined): boolean =>
  !!box && m.from.email.toLowerCase() === box.email.toLowerCase()

/** Who a row is about: the sender, or for your own mail the people it went to. */
function rowName(m: MailMessage, box: Mailbox | undefined): string {
  if (isOwn(m, box) && m.to?.length) return `To ${m.to.map(personName).join(', ')}`
  return personName(m.from)
}

interface RowProps {
  id: string
  tabbable: boolean
  /** Mail of several mailboxes together: show which one. */
  mixed: boolean
  onMenu: (id: string, x: number, y: number) => void
}

const Row = memo(function Row({ id, tabbable, mixed, onMenu }: RowProps) {
  const m = useStore((s) => s.mail.messages[id])
  const box = useStore((s) => s.mail.boxes.find((b) => b.id === m?.mailbox_id))
  const [active, cursor, selected] = useStore(
    useShallow((s) => [
      s.mail.openId === id && !s.mail.composing,
      s.mail.cursorId === id,
      s.mail.selected.includes(id),
    ]),
  )
  const compact = useStore((s) => s.prefs.compact)
  // In a list of one folder every row would say the same.
  const inRole = useStore(
    (s) => !!s.mail.view.role || (!!s.mail.view.folder && !s.mail.view.search.trim()),
  )
  const now = useNow()
  const fingers = useSwipeActions(() =>
    m && useStore.getState().mail.selected.length === 0 ? mailSwipe(m) : null,
  )
  if (!m) return <div className="row-wrap mail-row-wrap" />
  const name = rowName(m, box)
  const subject = m.subject || 'No subject'

  const onClick = (event: MouseEvent): void => {
    const s = useStore.getState()
    const picked = event.target instanceof Element && event.target.closest('.mail-pick')
    if (picked || event.shiftKey || hasMod(event) || s.mail.selected.length > 0) {
      haptic()
      s.selectMail(id, event.shiftKey)
    } else s.openMessageMail(id)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault()
      const at = event.currentTarget.getBoundingClientRect()
      return onMenu(id, at.left + 48, at.top + at.height / 2)
    }
    if (event.key !== ' ') return
    event.preventDefault()
    useStore.getState().selectMail(id)
  }

  return (
    <div
      {...fingers.props}
      className={`row-wrap mail-row-wrap${compact ? ' mail-compact' : ''}`}
      onContextMenu={(event) => {
        event.preventDefault()
        onMenu(id, event.clientX, event.clientY)
      }}
    >
      {fingers.buttons}
      <button
        className={`row mail-row${active ? ' active' : ''}${cursor ? ' cursor' : ''}${
          m.unread ? ' unread' : ''
        }${selected ? ' selected' : ''}`}
        data-mail={id}
        tabIndex={tabbable ? 0 : -1}
        aria-current={active || undefined}
        aria-pressed={selected || undefined}
        // Half a click ahead: the text is there when the button comes up.
        onPointerDown={(e) => {
          if (e.button === 0) void useStore.getState().loadMailBody(id)
        }}
        draggable={!m.web || pageDoesMore(box)}
        onDragStart={(e) => dragMail(e, id, subject)}
        onDragEnd={() => setTimeout(() => useFolders.getState().setDrag(null))}
        onClick={onClick}
        onKeyDown={onKeyDown}
      >
        <span className="row-face mail-pick" title="Select">
          {m.unread && <span className="mail-dot" role="img" aria-label="Unread" />}
          {selected ? (
            <span className="row-check">
              <Check size={compact ? 15 : 18} aria-hidden="true" />
            </span>
          ) : (
            <MailFace
              who={(isOwn(m, box) && m.to?.[0]) || m.from}
              size={compact ? 26 : 34}
              mail={m}
            />
          )}
        </span>
        <span className="row-text">
          <span className="row-line">
            <span className="row-name truncate">
              <bdi>{name}</bdi>
            </span>
            {mixed && box && <BoxTag box={box} />}
            {!!m.snoozed_until && <Clock size={12} className="row-muted" aria-label="Snoozed" />}
            {m.answered && <Reply size={12} className="row-muted" aria-label="Answered" />}
            {m.has_files && <Paperclip size={12} className="row-muted" aria-label="Has files" />}
            <span className="row-time">{formatRelative(m.date, now)}</span>
          </span>
          <span className="row-line">
            <span className="mail-subject truncate">{subject}</span>
            {m.folder && !inRole && (
              <span className="mail-found-in truncate" title={m.folder}>
                <bdi>{m.folder.split(' > ').at(-1)}</bdi>
              </span>
            )}
          </span>
          {!compact && <span className="mail-snippet truncate">{m.snippet}</span>}
        </span>
      </button>
      <CodeChip id={id} />
      <RowTools m={m} />
    </div>
  )
})

function RowTools({ m }: { m: MailMessage }) {
  const stars = useStore((s) => pageDoesMore(s.mail.boxes.find((b) => b.id === m.mailbox_id)))
  return (
    <>
      <button
        className="mail-later"
        aria-label="Snooze"
        title="Snooze (H)"
        tabIndex={-1}
        onClick={() => askSnooze([m.id])}
      >
        <Clock size={15} aria-hidden="true" />
      </button>
      {stars && (
        <button
          className={`mail-star${m.starred ? ' on' : ''}`}
          aria-label={m.starred ? 'Remove the star' : 'Add a star'}
          tabIndex={-1}
          onClick={() => void useStore.getState().markMail([m.id], { starred: !m.starred })}
        >
          <Star size={15} aria-hidden="true" />
          <Tick />
        </button>
      )}
    </>
  )
}

function Skeleton() {
  return (
    <div className="skeleton" role="status" aria-label="Loading mail">
      {Array.from({ length: 7 }, (_, i) => (
        <div key={i} className="row">
          <span className="bone" style={{ width: 34, height: 34, borderRadius: '50%' }} />
          <span className="row-text">
            <span className="bone" style={{ width: `${35 + ((i * 17) % 30)}%`, height: 11 }} />
            <span className="bone" style={{ width: `${55 + ((i * 23) % 35)}%`, height: 11 }} />
            <span className="bone" style={{ width: `${70 + ((i * 13) % 25)}%`, height: 9 }} />
          </span>
        </div>
      ))}
    </div>
  )
}
