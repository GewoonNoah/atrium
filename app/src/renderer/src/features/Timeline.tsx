import { viaName } from '@/lib/accounts'
import { td } from '@/lib/i18n'
import { ArrowDown, CalendarDays } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { Virtualizer, type VirtualizerHandle } from 'virtua'
import { useShallow } from 'zustand/react/shallow'
import type { Message, Receipt } from '@/api/types'
import { NetworkBadge, useNetwork } from '@/components/NetworkBadge'
import { useNow } from '@/hooks/useNow'
import { useTyped } from '@/hooks/useTyped'
import type { Conversation } from '@/lib/merge'
import { findMoments, type Moment } from '@/lib/moments'
import { formatClock } from '@/lib/time'
import {
  buildTimeline,
  dayOnTop,
  findFirstUnreadId,
  holds,
  movedOn,
  type Placed,
  type TimelineItem,
} from '@/lib/timeline'
import { typedText } from '@/lib/typed'
import { useStore } from '@/store'
import type { PastWindow } from '@/store/reducers'
import type { TimelineMeta } from '@/store/types'
import { focusComposer } from './commands'
import { MessageRow } from './MessageRow'
import { AgentRun } from './thread-parts/Agents'
import { HistoryStart } from './thread-parts/HistoryStart'
import { Moments } from './thread-parts/Moments'

const NEAR_BOTTOM = 80
const LOAD_OLDER_AT = 600
/** Rows that are always drawn where a chat opens: more than a phone shows. */
const START_ROWS = 16
/** How long the day above the messages stays after the scrolling stopped. */
const DAY_STAYS = 1400

const goToDate = (): void => useStore.getState().openDialog({ type: 'go-date' })

interface Props {
  conversation: Conversation
  messages: Message[]
  /** Several networks in one timeline: show where each stretch happened. */
  merged: boolean
  /** The conversation that the choices for this chat are kept under. */
  choiceKey: string
  /** `messages` are old ones that were jumped to, with newer ones not loaded after them. */
  past: PastWindow | null
}

/** Per message of yours: the people in a group who have read up to it. */
function useSeenBy(conversation: Conversation, messages: Message[]): Map<string, Receipt[]> {
  const groupIds = useMemo(
    () => conversation.chats.filter((c) => c.kind !== 'dm').map((c) => c.id),
    [conversation.chats],
  )
  // Only of these groups: somebody reads something in another chat all the time.
  const receipts = useStore(useShallow((s) => groupIds.map((id) => s.receipts[id])))
  const idsKey = conversation.chatIds.join(',')
  useEffect(() => {
    if (idsKey) useStore.getState().loadReceipts(idsKey.split(','))
  }, [idsKey])

  return useMemo(() => {
    const seen = new Map<string, Receipt[]>()
    for (const [i, chatId] of groupIds.entries()) {
      const mine = messages.filter(
        (m) =>
          m.chat_id === chatId &&
          m.sender.is_me &&
          !m.deleted &&
          m.status !== 'pending' &&
          m.status !== 'failed',
      )
      if (mine.length === 0) continue
      const ownIds = new Set(messages.filter((m) => m.sender.is_me).map((m) => m.sender.id))
      for (const r of Object.values(receipts[i] ?? {})) {
        if (!r.person_id || ownIds.has(r.person_id)) continue
        const at = mine.findLast((m) => m.timestamp <= r.read_up_to)
        if (!at) continue
        const readers = seen.get(at.id)
        if (readers) readers.push(r)
        else seen.set(at.id, [r])
      }
    }
    return seen
  }, [groupIds, messages, receipts])
}

export function Timeline({ conversation, messages, merged, choiceKey, past }: Props) {
  const { key } = conversation
  const newest = useStore((s) => s.timelines[key])
  const meta: TimelineMeta | undefined = past
    ? { status: 'ready', hasMore: past.hasMore, loadingMore: past.loadingOlder }
    : newest
  const detached = !!past
  const openedUnread = useStore((s) => s.openedUnread)
  const highlightId = useStore((s) => s.highlightId)
  const hideDeleted = useStore((s) => s.prefs.hideDeleted)
  // The one account of a lane has a key of its own; the choice belongs to the whole conversation.
  const hideAgents = useStore((s) => !!s.prefs.chats[choiceKey]?.hideAgents)
  /** Folded messages of agents that were opened here. */
  const [openAgents, setOpenAgents] = useState<ReadonlySet<string>>(new Set())
  // A message that someone jumps to, from search or a reply, has to be on the screen.
  if (
    hideAgents &&
    highlightId &&
    !openAgents.has(highlightId) &&
    messages.some((m) => m.id === highlightId && m.agent)
  ) {
    setOpenAgents(new Set([...openAgents, highlightId]))
  }
  const typingName = useStore((s) => {
    const id = conversation.chatIds.find((c) => s.typing[c])
    return id ? s.typing[id]?.senderName : undefined
  })
  const now = useNow()
  const day = new Date(now).toDateString()
  const ready = meta?.status === 'ready'
  const seenBy = useSeenBy(conversation, messages)
  const typed = useTyped(conversation.chatIds)

  // The divider stays where it was when the conversation was opened.
  const [divider, setDivider] = useState<{ id?: string; count: number } | null>(null)
  if (!detached && ready && !divider && messages.length > 0) {
    setDivider({ id: findFirstUnreadId(messages, openedUnread), count: openedUnread })
  }

  const items = useMemo(
    () =>
      buildTimeline(messages, {
        now,
        separateNetworks: merged && conversation.networks.length > 1,
        groupChatIds: new Set(conversation.chats.filter((c) => c.kind !== 'dm').map((c) => c.id)),
        firstUnreadId: divider?.id,
        unreadCount: divider?.count,
        hideDeleted,
        hideAgents,
        openAgents,
        typed,
        past: detached,
      }),
    // Day labels only change at midnight, so `day` stands in for `now`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      messages,
      merged,
      conversation,
      divider,
      hideDeleted,
      hideAgents,
      openAgents,
      typed,
      detached,
      day,
    ],
  )

  const openRun = useCallback((run: Message[]) => {
    setOpenAgents((open) => new Set([...open, ...run.map((m) => m.id)]))
  }, [])

  const severalDeleted = useMemo(
    () => messages.filter((m) => m.deleted && m.kept).length > 1,
    [messages],
  )
  const last = messages.findLast((m) => !(hideDeleted && m.deleted))
  const statusId = !detached && last?.sender.is_me && !last.deleted ? last.id : undefined
  // When the other person read your last message; a group shows its faces instead.
  const readAt = useStore((s) => {
    if (!statusId || !last || conversation.kind !== 'dm') return undefined
    const theirs = Object.values(s.receipts[last.chat_id] ?? {}).filter(
      (r) => r.read_up_to >= last.timestamp && r.read_at,
    )
    return theirs.length > 0 ? Math.max(...theirs.map((r) => r.read_at as number)) : undefined
  })

  const scroller = useRef<HTMLDivElement>(null)
  const list = useRef<VirtualizerHandle>(null)
  /** Following the end. Never in old messages: their end is not the end of the chat. */
  const atBottom = useRef(!detached)
  const wasDetached = useRef(detached)
  const detachedNow = useRef(detached)
  detachedNow.current = detached
  const lastTop = useRef(0)
  /** When the reader last used wheel, keys, touch or the scrollbar. Only that lets go of the end. */
  const lastInput = useRef(0)
  const pointerHeld = useRef(false)
  /** Short window after opening in which the start position is kept while rows are measured. */
  const opening = useRef(false)
  const [showJump, setShowJump] = useState(false)
  const [newBelow, setNewBelow] = useState(0)

  // virtua keeps the view steady when rows are added at the top, but must be told so.
  const firstId = messages[0]?.id
  const previousFirst = useRef<string | undefined>(undefined)
  const previousLast = useRef<string | undefined>(undefined)
  const prepended =
    previousFirst.current !== undefined &&
    firstId !== previousFirst.current &&
    messages.some((m) => m.id === previousFirst.current)

  const toBottom = useCallback((smooth = false) => {
    const el = scroller.current
    if (!el) return
    atBottom.current = true
    // The list has not measured its rows yet and calls onResize when it has. Moving before that
    // counts as scrolling, and on an iPhone it then draws the rows in the wrong place until the
    // scrolling is over.
    if (list.current?.viewportSize === 0) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
  }, [])

  const lastId = last?.client_txn_id ?? last?.id
  const lastIsMe = last?.sender.is_me ?? false
  useLayoutEffect(() => {
    const isNew = previousLast.current !== undefined && lastId !== previousLast.current
    previousFirst.current = firstId
    previousLast.current = lastId
    // Messages that are paged in are not news, also the last page that reaches the newest.
    const paged = detached || wasDetached.current
    wasDetached.current = detached
    if (paged) return
    if (isNew && lastIsMe) atBottom.current = true
    else if (isNew && !atBottom.current) setNewBelow((n) => n + 1)
    if (atBottom.current) toBottom()
  }, [items, firstId, lastId, lastIsMe, toBottom, typingName, detached])

  // Where to start: at the end when the unread part fits in the window, otherwise with the
  // divider near the top. Rows, images and fonts settle after the first paint, so the choice
  // is repeated for a moment (until the reader scrolls) instead of made once.
  const dividerIndexRef = useRef(-1)
  dividerIndexRef.current = divider?.count ? items.findIndex((i) => i.type === 'unread') : -1
  // The list draws the rows around the scroll position it last heard of. Opening moves to the end
  // before it hears anything, and Safari on a phone can leave out the event that says so: the chat
  // was then empty for a moment, or until somebody scrolled. These rows do not wait for that.
  const dividerIndex = dividerIndexRef.current
  const always = useMemo(() => {
    const rows = new Set<number>()
    for (let i = Math.max(0, items.length - START_ROWS); i < items.length; i += 1) rows.add(i)
    if (dividerIndex >= 0)
      for (let i = dividerIndex; i < Math.min(items.length, dividerIndex + START_ROWS); i += 1)
        rows.add(i)
    return [...rows]
  }, [items.length, dividerIndex])
  const unreadCount = divider?.count ?? 0
  const place = useCallback(() => {
    const handle = list.current
    if (!handle || !opening.current || handle.viewportSize === 0 || detachedNow.current) return
    const index = dividerIndexRef.current
    if (index >= 0 && handle.scrollSize - handle.getItemOffset(index) > handle.viewportSize - 24) {
      atBottom.current = false
      handle.scrollToIndex(index, { align: 'start', offset: -56 })
      setShowJump(true)
      setNewBelow(unreadRef.current)
    } else {
      toBottom()
    }
  }, [toBottom])
  const unreadRef = useRef(0)
  unreadRef.current = unreadCount
  const hasContent = ready && messages.length > 0

  // The list measures its window through a ResizeObserver. When that first report is lost
  // (it has happened under load) the list thinks the window has no height and draws nothing.
  // Starting it again fixes that, so a conversation never stays empty.
  const [epoch, setEpoch] = useState(0)
  const restarts = useRef(0)
  useEffect(() => {
    if (!hasContent) return
    const check = (): void => {
      const el = scroller.current
      const handle = list.current
      if (
        el &&
        handle &&
        document.visibilityState === 'visible' &&
        el.clientHeight > 0 &&
        handle.viewportSize === 0 &&
        restarts.current < 8
      ) {
        restarts.current += 1
        setEpoch((e) => e + 1)
      }
    }
    // Each start waits a little longer for its first report than the one before.
    const timer = setTimeout(check, 150 + restarts.current * 150)
    document.addEventListener('visibilitychange', check)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [hasContent, epoch])
  useEffect(() => {
    if (!hasContent) return
    opening.current = true
    lastInput.current = 0
    const timers = [0, 60, 160, 400, 900].map((ms) => setTimeout(place, ms))
    const end = setTimeout(() => (opening.current = false), 1400)
    // Reading fonts.ready forces a layout of all newly mounted rows. Resize
    // already places them initially. Only listen for fonts that finish later.
    document.fonts?.addEventListener('loadingdone', place)
    place()
    return () => {
      document.fonts?.removeEventListener('loadingdone', place)
      timers.forEach(clearTimeout)
      clearTimeout(end)
      opening.current = false
    }
  }, [hasContent, place])

  // Rows are measured after the first paint and the composer can grow; keep the end in view.
  const onResize = useCallback(() => {
    if (opening.current) place()
    else if (atBottom.current) toBottom()
  }, [toBottom, place])

  const readerMoved = useCallback(() => {
    lastInput.current = Date.now()
    opening.current = false
  }, [])
  useEffect(() => {
    const up = (): void => {
      pointerHeld.current = false
    }
    window.addEventListener('pointerup', up)
    return () => window.removeEventListener('pointerup', up)
  }, [])

  const moments = useMemo(() => findMoments(items), [items])
  const [reading, setReading] = useState(-1)
  /** The last moment that started above the middle of the window. */
  const followMoment = useCallback(() => {
    const handle = list.current
    if (!handle || moments.length === 0) return
    const middle = handle.findItemIndex(handle.scrollOffset + handle.viewportSize / 2)
    const at = atBottom.current
      ? moments.length - 1
      : moments.findLastIndex((m) => m.index <= middle)
    setReading(Math.max(0, at))
  }, [moments])
  useEffect(followMoment, [followMoment])

  const jumpTo = useCallback((moment: Moment) => {
    opening.current = false
    atBottom.current = false
    const go = (): void =>
      list.current?.scrollToIndex(moment.index, { align: 'start', offset: -48 })
    go()
    // Twice: the second pass corrects for rows that were only estimated during the first.
    setTimeout(go, 60)
  }, [])

  // The day of what is at the top, while the reader scrolls through older messages.
  const [dayAbove, setDayAbove] = useState<string | null>(null)
  const [dayShown, setDayShown] = useState(false)
  const dayTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const hideDaySoon = useCallback(() => {
    clearTimeout(dayTimer.current)
    dayTimer.current = setTimeout(() => setDayShown(false), DAY_STAYS)
  }, [])
  useEffect(() => () => clearTimeout(dayTimer.current), [])

  const maybeLoadOlder = useCallback(() => {
    const el = scroller.current
    if (!el || el.scrollTop >= LOAD_OLDER_AT) return
    const s = useStore.getState()
    if (detachedNow.current) void s.loadPast(false)
    else void s.loadOlder(key)
  }, [key])

  const maybeLoadNewer = useCallback(() => {
    const el = scroller.current
    if (!el || !detachedNow.current) return
    if (el.scrollHeight - el.scrollTop - el.clientHeight < LOAD_OLDER_AT)
      void useStore.getState().loadPast(true)
  }, [])

  const onScroll = (): void => {
    const el = scroller.current
    if (!el) return
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM
    // Rows growing or being measured also move the scroll position; only the reader lets go.
    const movedUp = el.scrollTop < lastTop.current - 1
    lastTop.current = el.scrollTop
    const byReader = pointerHeld.current || Date.now() - lastInput.current < 500
    if (near && !detached) atBottom.current = true
    else if (movedUp && byReader) atBottom.current = false
    setShowJump(!atBottom.current)
    if (near) setNewBelow(0)
    const handle = list.current
    const label =
      byReader && !near && handle
        ? dayOnTop(items, handle.findItemIndex(handle.scrollOffset), now)
        : null
    if (label) {
      setDayAbove(label)
      setDayShown(true)
      hideDaySoon()
    } else if (near || byReader) {
      setDayShown(false)
    }
    followMoment()
    maybeLoadOlder()
    maybeLoadNewer()
    if (near && !detached) useStore.getState().sawLatest()
  }

  useEffect(() => {
    const go = (): void => {
      if (detachedNow.current) useStore.getState().toLatest()
      else toBottom(true)
    }
    window.addEventListener('atrium:latest', go)
    return () => window.removeEventListener('atrium:latest', go)
  }, [toBottom])

  // A first page that does not fill the window never scrolls, so check after each load too.
  const canLoadMore = ready && meta.hasMore && !meta.loadingMore
  useEffect(() => {
    if (!canLoadMore) return
    const frame = requestAnimationFrame(maybeLoadOlder)
    return () => cancelAnimationFrame(frame)
  }, [canLoadMore, items.length, maybeLoadOlder])

  // The same for the newer end of old messages; and an end that shows without scrolling is read.
  const held = useStore((s) => s.unreadHeld !== null)
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      maybeLoadNewer()
      const el = scroller.current
      if (!held || detached || !el) return
      if (el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM)
        useStore.getState().sawLatest()
    })
    return () => cancelAnimationFrame(frame)
    // By the messages, not the rows: a page of answers in a thread adds no row.
  }, [messages.length, items.length, detached, held, maybeLoadNewer])

  const placed = useRef<Placed | null>(null)
  useEffect(() => {
    if (!highlightId) {
      placed.current = null
      return
    }
    const index = items.findIndex((i) => holds(i, highlightId))
    if (index < 0) return
    atBottom.current = false
    opening.current = false
    setShowJump(true)
    const go = (): void => {
      if (movedOn(placed.current, highlightId, lastInput.current)) return
      placed.current = { id: highlightId, at: Date.now() }
      list.current?.scrollToIndex(index, { align: 'center' })
    }
    // Twice: the second pass corrects for rows that were only estimated during the first.
    go()
    const again = setTimeout(go, 60)
    const done = setTimeout(() => useStore.getState().clearHighlight(), 2200)
    return () => {
      clearTimeout(again)
      clearTimeout(done)
    }
  }, [highlightId, items])

  // Screen readers hear new messages without the whole list being a live region.
  const [heard, setHeard] = useState('')
  const lastHeard = useRef<string | undefined>(undefined)
  useEffect(() => {
    // Old messages are not news.
    if (detached) {
      lastHeard.current = undefined
      return
    }
    if (
      lastHeard.current !== undefined &&
      lastId !== lastHeard.current &&
      last &&
      !last.sender.is_me
    ) {
      setHeard(`${last.sender.name}: ${last.text || 'sent an attachment'}`)
    }
    lastHeard.current = lastId
  }, [lastId, last, detached])

  // Arrow keys walk through the messages; Enter on one opens its menu.
  const onKeyDown = (event: ReactKeyboardEvent): void => {
    if (['ArrowUp', 'PageUp', 'Home', 'ArrowDown', 'PageDown', 'End', ' '].includes(event.key)) {
      readerMoved()
    }
    if (event.defaultPrevented || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
    const target = event.target as HTMLElement
    const onRow = target.classList.contains('msg')
    if (target !== scroller.current && !onRow) return
    const rows = [...(scroller.current?.querySelectorAll<HTMLElement>('.msg') ?? [])]
    if (rows.length === 0) return
    event.preventDefault()
    const at = onRow ? rows.indexOf(target) : -1
    const step = event.key === 'ArrowDown' ? 1 : -1
    if (step === 1 && at === rows.length - 1 && !detached) {
      // Below the newest message is the field where you write.
      focusComposer()
      return
    }
    const next = at < 0 ? (step === 1 ? rows[0] : rows.at(-1)) : rows[at + step]
    next?.focus({ preventScroll: false })
  }

  const ended = useStore((s) => conversation.chatIds.every((id) => s.historyEnd[id]))
  if (messages.length === 0) {
    return (
      <div className="timeline empty">
        {meta?.status === 'error' ? (
          <>
            <h2>Could not load messages</h2>
            <p>Check that Atrium is running, then try again.</p>
            <button className="btn" onClick={() => void useStore.getState().loadTimeline(key)}>
              Try again
            </button>
          </>
        ) : ready && ended ? (
          <p>No messages yet. Say hello.</p>
        ) : ready && !meta.hasMore ? (
          // Nothing is stored here yet, but the network may have the conversation.
          <HistoryStart conversation={conversation} />
        ) : (
          <span className="spinner" role="status" aria-label="Loading messages" />
        )}
      </div>
    )
  }

  return (
    <div className="timeline-wrap">
      {meta?.loadingMore && (
        <span className="timeline-loading">
          <span className="spinner" role="status" aria-label="Loading older messages" />
        </span>
      )}
      <div
        className="timeline scroll"
        ref={scroller}
        onScroll={onScroll}
        onWheel={readerMoved}
        onTouchMove={readerMoved}
        onPointerDown={() => {
          pointerHeld.current = true
          readerMoved()
        }}
        onKeyDown={onKeyDown}
        tabIndex={0}
        role="region"
        aria-label="Messages"
      >
        <div className="timeline-spacer" />
        {!detached && ready && !meta.hasMore && <HistoryStart conversation={conversation} />}
        {
          <Virtualizer
            key={epoch}
            ref={list}
            scrollRef={scroller}
            shift={prepended}
            bufferSize={600}
            keepMounted={always}
            onResize={onResize}
          >
            {items.map((item) => (
              <Item
                key={item.id}
                item={item}
                highlighted={holds(item, highlightId)}
                dm={conversation.kind === 'dm'}
                onOpenAgents={openRun}
                severalDeleted={severalDeleted}
                showStatus={holds(item, statusId)}
                readAt={holds(item, statusId) ? readAt : undefined}
                seenBy={
                  item.type === 'message'
                    ? seenBy.get((item.album?.at(-1) ?? item.message).id)
                    : undefined
                }
              />
            ))}
          </Virtualizer>
        }
        <div className="timeline-foot" aria-live="polite">
          {typingName && !detached && (
            <span className="typing">
              <span className="typing-dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              {typingName} is typing
            </span>
          )}
        </div>
      </div>
      <button
        type="button"
        className={`day-float${dayShown ? ' on' : ''}`}
        tabIndex={-1}
        aria-hidden={!dayShown}
        aria-label={`${dayAbove ?? ''}, go to a date`}
        title="Go to a date"
        onClick={goToDate}
        onPointerEnter={() => clearTimeout(dayTimer.current)}
        onPointerLeave={hideDaySoon}
      >
        <CalendarDays size={13} aria-hidden="true" />
        {dayAbove}
      </button>
      <Moments moments={moments} current={reading} now={now} onJump={jumpTo} />
      <div className="sr-only" role="status" aria-live="polite">
        {heard}
      </div>
      {detached ? (
        <button type="button" className="jump" onClick={() => useStore.getState().toLatest()}>
          <ArrowDown size={16} />
          <span>To the latest messages</span>
          {conversation.unread > 0 && <span>{conversation.unread} new</span>}
        </button>
      ) : null}
      {!detached && showJump && (
        <button
          type="button"
          className="jump"
          aria-label={
            newBelow > 0
              ? `Jump to the latest message, ${newBelow} new`
              : 'Jump to the latest message'
          }
          onClick={() => toBottom(true)}
        >
          <ArrowDown size={16} />
          {newBelow > 0 && <span>{newBelow} new</span>}
        </button>
      )}
    </div>
  )
}

interface ItemProps {
  item: TimelineItem
  highlighted: boolean
  dm: boolean
  onOpenAgents: (run: Message[]) => void
  severalDeleted: boolean
  showStatus: boolean
  readAt?: number
  seenBy?: Receipt[]
}

function Item(props: ItemProps) {
  const { item, highlighted, dm, onOpenAgents, severalDeleted, showStatus, readAt, seenBy } = props
  switch (item.type) {
    case 'day':
      return (
        <div className="separator">
          <button
            type="button"
            className="separator-day"
            tabIndex={-1}
            title="Go to a date"
            onClick={goToDate}
          >
            {item.label}
          </button>
        </div>
      )
    case 'network':
      return (
        <NetworkSeparator
          network={item.network}
          accountId={item.accountId}
          from={item.from}
          dayLabel={item.newDay ? item.dayLabel : null}
        />
      )
    case 'unread':
      return (
        <div className="separator new">
          <span>{item.count === 1 ? '1 new message' : `${item.count} new messages`}</span>
        </div>
      )
    case 'notice':
      return <div className="separator notice">{td(item.message.text)}</div>
    case 'typed':
      return (
        <div className="separator notice">
          {typedText(item.entries)} ·{'\u00a0'}
          {formatClock(item.entries.at(-1)?.to ?? 0)}
        </div>
      )
    case 'agents':
      return <AgentRun messages={item.messages} onOpen={onOpenAgents} />
    case 'message':
      return (
        <MessageRow
          message={item.message}
          album={item.album}
          firstInGroup={item.firstInGroup}
          lastInGroup={item.lastInGroup}
          timeBelow={item.timeBelow}
          showSender={item.showSender}
          reserveAvatar={!dm}
          highlighted={highlighted}
          showStatus={showStatus}
          readAt={readAt}
          seenBy={seenBy}
          severalDeleted={severalDeleted}
        />
      )
  }
}

function Via({ network, accountId }: { network: string; accountId: string }) {
  const { name: networkName } = useNetwork(network)
  const name = useStore((s) => viaName(s.accounts, accountId, networkName))
  return (
    <span className="net-via">
      <NetworkBadge id={network} size={14} />
      <span className="truncate">{name}</span>
    </span>
  )
}

/** Where the conversation goes on, and where it was before that. */
function NetworkSeparator(props: {
  network: string
  accountId: string
  from?: { network: string; accountId: string }
  dayLabel: string | null
}) {
  const { network, accountId, from, dayLabel } = props
  const day = dayLabel && /^(Today|Yesterday)$/.test(dayLabel) ? dayLabel.toLowerCase() : dayLabel
  return (
    <div className="separator net">
      {from && (
        <>
          <Via {...from} />
          <span>→</span>
        </>
      )}
      <Via network={network} accountId={accountId} />
      {day && <span>· {day}</span>}
    </div>
  )
}
