import { AccountAvatar } from '@/components/AccountAvatar'
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Bot,
  BotOff,
  EyeOff,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  Phone,
  Plus,
  Search,
  Video,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useCalls } from '@/calls'
import { callChat } from '@/calls/text'
import { Avatar } from '@/components/Avatar'
import { Logo } from '@/components/Logo'
import { useNetwork } from '@/components/NetworkBadge'
import { Popover } from '@/components/Popover'
import { useActiveConversation } from '@/hooks/useConversations'
import { useOnline } from '@/hooks/useOnline'
import { accountLevel, accountStatusText } from '@/lib/health'
import { keysOf, showCombo, type HotkeyId } from '@/lib/hotkeys'
import { formatShortcut } from '@/lib/keys'
import { defaultChatId, photoOf, type Conversation as Convo } from '@/lib/merge'
import { movedTo } from '@/lib/moved'
import { joinNames, networkInfo } from '@/lib/networks'
import { privacyOf } from '@/lib/prefs'
import { useStore } from '@/store'
import { chatKey } from '@/store/conversations'
import { mergeTimeline } from '@/store/selectors'
import { useNarrow, usePhone } from '@/hooks/useNarrow'
import { Composer } from './Composer'
import { showPlace } from './sync/elsewhere'
import { SelectionBar } from './thread-parts/SelectionBar'
import { ContactPanel } from './ContactPanel'
import { accountLabel, viaName } from '@/lib/accounts'
import { useMembers } from './members'
import { ChatMenu } from './RowMenu'
import { LookAround } from './Sample'
import { Sheet } from './Sheet'
import { SidePanelHost } from './SidePanel'
import { Timeline } from './Timeline'

export function Conversation() {
  // A window for one chat is small: start with the details closed (without changing the saved choice).
  useEffect(() => {
    if (useStore.getState().soloKey) useStore.setState({ panelOpen: false })
  }, [])
  const conversation = useActiveConversation()
  const panelOpen = useStore((s) => s.panelOpen)
  const side = useStore((s) => s.side)
  const narrow = useNarrow()
  const phone = usePhone()
  const noAccounts = useStore((s) => s.loaded && Object.keys(s.accounts).length === 0)
  const key = conversation?.key
  /** The one account that is picked in the header, for the conversation it was picked in. */
  const [picked, setPicked] = useState<{ key: string; chatId: string } | null>(null)
  // Old messages that were jumped to are of the whole conversation, not of one account.
  const past = useStore((s) => !!s.past && s.past.key === key)
  if (picked && (picked.key !== key || past)) setPicked(null)

  // In a narrow window a panel is a sheet that hides the chat, so it never opens on its own:
  // not at start and not when another chat opens. The saved choice for wide windows stays.
  useEffect(() => {
    if (!narrow) return
    const s = useStore.getState()
    if (s.panelOpen) useStore.setState({ panelOpen: false })
    if (s.side && s.side.type !== 'find') s.setSide(null)
  }, [narrow, key])

  if (!conversation) return noAccounts ? <FirstRun /> : <NothingOpen />
  const lane =
    picked?.key === conversation.key && conversation.chatIds.includes(picked.chatId)
      ? picked.chatId
      : null
  const panel = side ? (
    <SidePanelHost side={side} conversation={conversation} />
  ) : (
    panelOpen && (
      <ContactPanel key={`panel:${conversation.key}`} conversation={conversation} lane={lane} />
    )
  )
  // Find stays next to the messages (the inbox steps aside); everything else becomes a sheet. On a
  // phone nothing fits next to them.
  const sheet = narrow && panel && (phone || side?.type !== 'find')
  const closeSheet = (): void => {
    if (side) useStore.getState().setSide(null)
    else useStore.setState({ panelOpen: false })
  }
  return (
    <>
      <Thread
        key={conversation.key}
        conversation={conversation}
        lane={lane}
        onLane={(chatId) => {
          if (past) useStore.getState().toLatest()
          setPicked(chatId ? { key: conversation.key, chatId } : null)
        }}
      >
        {sheet && (
          <Sheet label={side ? 'Panel' : 'Details'} onClose={closeSheet}>
            {phone && !side && (
              <header className="side-head">
                <div className="side-title">
                  <h2>Details</h2>
                </div>
                <button className="icon-btn small" aria-label="Close" onClick={closeSheet}>
                  <X size={16} />
                </button>
              </header>
            )}
            {panel}
          </Sheet>
        )}
      </Thread>
      {!sheet && panel}
    </>
  )
}

function FirstRun() {
  return (
    <main className="thread">
      <div className="empty welcome">
        <Logo size={52} />
        <h2>Welcome to Atrium</h2>
        <p>One calm inbox for all your chats. Connect your first account to get started.</p>
        <button className="btn primary" onClick={() => useStore.getState().setView('add-account')}>
          <Plus size={16} aria-hidden="true" /> Add an account
        </button>
        <LookAround />
      </div>
    </main>
  )
}

function NothingOpen() {
  const phone = usePhone()
  return (
    <main className="thread">
      <div className="empty">
        <Logo size={44} />
        <h2>Pick a conversation</h2>
        {phone ? (
          <button className="btn" onClick={() => useStore.getState().closeConversation()}>
            Back to all chats
          </button>
        ) : (
          <p>
            Or press <span className="kbd">{formatShortcut(['mod', 'K'])}</span> to jump to anyone.
          </p>
        )}
      </div>
    </main>
  )
}

interface ThreadProps {
  conversation: Convo
  /** Chat shown on its own, or null for the merged timeline. */
  lane: string | null
  onLane: (chatId: string | null) => void
  children?: ReactNode
}

function Thread({ conversation, lane, onLane, children }: ThreadProps) {
  const [pickedChatId, setPickedChatId] = useState<string | null>(null)
  // Only the lists of these chats: a message elsewhere leaves the timeline alone.
  const lists = useStore(
    useShallow((s) => (lane ? [lane] : conversation.chatIds).map((id) => s.messages[id])),
  )
  // One account on its own is a timeline of its own, with its own place in the history.
  const shown = useMemo<Convo>(() => {
    const chat = conversation.chats.find((c) => c.id === lane)
    if (!chat) return conversation
    return {
      ...conversation,
      key: chatKey(chat.id),
      chats: [chat],
      chatIds: [chat.id],
      networks: [chat.network],
      accountIds: [chat.account_id],
    }
  }, [conversation, lane])
  // Also when an account or network joins the conversation while it is open.
  const shownKey = shown.key
  const shownChats = [...shown.chatIds].sort().join(' ')
  useEffect(() => {
    const { timelines, loadTimeline } = useStore.getState()
    if (lane || timelines[shownKey]?.chats !== shownChats) void loadTimeline(shownKey)
  }, [lane, shownKey, shownChats])
  // Of a chat that is loaded further back than the others, the older part waits for the others.
  const from = useStore((s) => (lane ? undefined : s.timelines[conversation.key]?.from))
  const messages = useMemo(() => {
    const all = mergeTimeline(lists)
    return from === undefined ? all : all.filter((m) => m.timestamp >= from)
  }, [lists, from])
  const past = useStore((s) => (s.past?.key === conversation.key ? s.past : null))
  const jumps = useStore((s) => s.jumps)
  // An account that joins the conversation is not in the old messages.
  const stale = !!past && [...past.chatIds].sort().join(' ') !== shownChats
  useEffect(() => {
    if (stale && !lane) useStore.getState().toLatest()
  }, [stale, lane])
  // The composer stays with the newest messages: that is where an answer goes.
  const onScreen = past?.messages ?? messages
  const lastIncoming = messages.findLast((m) => !m.sender.is_me)?.chat_id
  const picked = pickedChatId && conversation.chatIds.includes(pickedChatId) ? pickedChatId : null
  // Opened from the inbox of one account: answer from that account.
  const accountFilter = useStore((s) => s.accountFilter)
  const ofFilter = conversation.chats.find((c) => c.account_id === accountFilter)?.id
  const targetId = lane ?? picked ?? ofFilter ?? defaultChatId(conversation, lastIncoming)
  const target = conversation.chats.find((c) => c.id === targetId) ?? conversation.chats[0]

  return (
    <main className="thread" aria-label={conversation.title}>
      <Header
        conversation={conversation}
        lane={lane}
        onLane={onLane}
        agents={onScreen.some((m) => m.agent)}
      />
      <Notices accountId={target?.account_id} />
      <div className="thread-body">
        <Timeline
          key={`${lane ?? 'all'}:${jumps}`}
          conversation={shown}
          messages={onScreen}
          past={past}
          merged={!lane}
          choiceKey={conversation.key}
        />
        {target && (
          <Composer
            conversation={conversation}
            chat={target}
            messages={messages}
            canSwitch={!lane}
            onSwitch={setPickedChatId}
          />
        )}
        <SelectionBar messages={onScreen} />
      </div>
      {children}
    </main>
  )
}

/** Lines above the messages for what is wrong: offline or a broken account. Requests and blocks are in the composer. */
function Notices({ accountId }: { accountId?: string }) {
  const online = useOnline()
  const account = useStore((s) => (accountId ? s.accounts[accountId] : undefined))
  const networks = useStore((s) => s.networks)
  const { reconnectAccount, showToast } = useStore.getState()
  const level = account ? accountLevel(account) : 'ok'
  const place = movedTo(account)
  const signIn = account?.state === 'bad_credentials' || account?.state === 'logged_out'

  return (
    <>
      {!online && (
        <div className="notice-bar warn" role="status">
          You are offline. Messages you write wait here and go out when you are back.
        </div>
      )}
      {online && account && level !== 'ok' && (
        <div className={`notice-bar ${level}`} role="status">
          <span className="truncate">
            {level === 'syncing'
              ? `${networkInfo(networks, account.network).name} is connecting…`
              : accountStatusText(account, networkInfo(networks, account.network).name, Date.now())}
          </span>
          {level === 'warn' && (
            <button
              className="link-btn"
              onClick={() =>
                place
                  ? void showPlace(place)
                  : signIn
                    ? useStore.getState().signIn(account.network)
                    : void reconnectAccount(account.id).catch(() =>
                        showToast('Could not reconnect', { tone: 'error' }),
                      )
              }
            >
              {place ? 'Show these chats' : signIn ? 'Sign in' : 'Reconnect'}
            </button>
          )}
        </div>
      )}
    </>
  )
}

function useSubtitle(conversation: Convo): string {
  const networks = useStore((s) => s.networks)
  const accounts = useStore((s) => s.accounts)
  const typing = useStore((s) => {
    const id = conversation.chatIds.find((chatId) => s.typing[chatId])
    return id ? s.typing[id]?.senderName : undefined
  })
  const group = conversation.kind !== 'dm'
  const primary = conversation.chats[0]
  const { people } = useMembers(
    group && conversation.chats.length === 1 ? (primary?.id ?? null) : null,
  )
  const names = conversation.networks.map((id) => networkInfo(networks, id).name)
  if (typing) return group ? `${typing} is typing…` : 'typing…'
  if (conversation.chats.length > 1) {
    const ways = [
      ...new Set(
        conversation.chats.map((c) =>
          viaName(accounts, c.account_id, networkInfo(networks, c.network).name),
        ),
      ),
    ]
    return `${joinNames(ways)}, merged`
  }
  const kind = { dm: '', group: 'Group on ', channel: 'Channel on ', status: '' }[conversation.kind]
  const account = accounts[primary?.account_id ?? '']
  const sameNetwork = Object.values(accounts).filter((a) => a.network === account?.network).length
  const via = sameNetwork > 1 && account ? ` · ${accountLabel(account)}` : ''
  const count = people ? ` · ${people.length} ${people.length === 1 ? 'member' : 'members'}` : ''
  return `${kind}${names[0] ?? ''}${via}${count}`
}

interface HeaderProps {
  conversation: Convo
  lane: string | null
  onLane: (chatId: string | null) => void
  /** AI agents wrote in this chat. */
  agents: boolean
}

function Tip({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <span className="tip" data-tip={text}>
      {children}
    </span>
  )
}

function keyHint(id: HotkeyId, custom: Record<string, string>): string {
  const combo = showCombo(keysOf(id, custom))
  return combo ? ` (${combo})` : ''
}

function Header({ conversation, lane, onLane, agents }: HeaderProps) {
  const panelOpen = useStore((s) => s.panelOpen)
  const side = useStore((s) => s.side)
  const solo = useStore((s) => s.soloKey !== null)
  const wide = useStore((s) => s.inboxHidden && s.soloKey === null)
  const hotkeys = useStore((s) => s.prefs.hotkeys)
  const incognito = useStore((s) => !privacyOf(s.prefs, conversation.key).receipts)
  const noAgents = useStore((s) => !!s.prefs.chats[conversation.key]?.hideAgents)
  const subtitle = useSubtitle(conversation)
  const photo = useStore((s) =>
    photoOf(conversation, lane, s.contacts[conversation.contactId ?? '']),
  )
  const phone = usePhone()
  const { archive, unarchive, setPanelOpen, setSide, setChatPref, toggleIncognito } =
    useStore.getState()
  const title = conversation.title || 'Unnamed chat'
  const callable = callChat(conversation, lane)
  const inCall = useCalls((s) => !!s.mine || !!s.starting)
  const { start } = useCalls.getState()
  const details = panelOpen && !side
  const toggleDetails = (): void => setPanelOpen(!details)

  return (
    <header className="chat-head">
      {wide && !phone && (
        <Tip text={`Show the inbox${keyHint('focus', hotkeys)}`}>
          <button
            className="icon-btn"
            aria-label="Show the inbox"
            onClick={() => useStore.getState().setInboxHidden(false)}
          >
            <PanelLeft size={18} />
          </button>
        </Tip>
      )}
      {phone && !solo && (
        <button
          className="icon-btn chat-back"
          aria-label="Back to all chats"
          onClick={() => useStore.getState().closeConversation()}
        >
          <ArrowLeft size={20} />
        </button>
      )}
      <button
        className="chat-who"
        onClick={toggleDetails}
        aria-label={`Details of ${title}`}
        aria-expanded={details}
      >
        <Avatar
          name={title}
          seed={conversation.contactId ?? conversation.key}
          url={photo}
          size={36}
        />
        <span className="chat-title">
          <h2 className="truncate">{title}</h2>
          <span className="truncate">{subtitle}</span>
        </span>
      </button>
      {conversation.chats.length > 1 && (
        <div className="segmented lanes" role="group" aria-label="Show messages from">
          <button aria-pressed={!lane} onClick={() => onLane(null)}>
            All
          </button>
          {conversation.chats.map((chat) => (
            <LaneButton
              key={chat.id}
              network={chat.network}
              accountId={chat.account_id}
              pressed={lane === chat.id}
              onClick={() => onLane(chat.id)}
            />
          ))}
        </div>
      )}
      <div className="chat-actions">
        {incognito && (
          <Tip text="Reading privately: others do not see that you read this. Click to turn off.">
            <button
              className="icon-btn incognito on"
              aria-label="Read privately"
              aria-pressed
              onClick={() => toggleIncognito(conversation.key)}
            >
              <EyeOff size={18} />
            </button>
          </Tip>
        )}
        {(agents || noAgents) && (
          <Tip text={noAgents ? 'Show agent messages' : 'Hide agent messages'}>
            <button
              className="icon-btn"
              aria-label="Show agent messages"
              aria-pressed={!noAgents}
              onClick={() =>
                setChatPref(conversation.key, { hideAgents: noAgents ? undefined : true })
              }
            >
              {noAgents ? <BotOff size={18} /> : <Bot size={18} />}
            </button>
          </Tip>
        )}
        {callable && (
          <Tip text="Call">
            <button
              className="icon-btn"
              aria-label="Call"
              disabled={inCall}
              onClick={() => void start(callable.id, false)}
            >
              <Phone size={18} />
            </button>
          </Tip>
        )}
        {callable?.capabilities.video_call && (
          <Tip text="Video call">
            <button
              className="icon-btn"
              aria-label="Video call"
              disabled={inCall}
              onClick={() => void start(callable.id, true)}
            >
              <Video size={18} />
            </button>
          </Tip>
        )}
        <Tip text={`Search in chat${keyHint('find', hotkeys)}`}>
          <button
            className="icon-btn"
            aria-label="Search in chat"
            aria-pressed={side?.type === 'find'}
            onClick={() => setSide(side?.type === 'find' ? null : { type: 'find' })}
          >
            <Search size={18} />
          </button>
        </Tip>
        {!phone && (
          <Tip
            text={conversation.archived ? 'Move to inbox' : `Archive${keyHint('archive', hotkeys)}`}
          >
            {conversation.archived ? (
              <button
                className="icon-btn spare"
                aria-label="Move to inbox"
                onClick={() => unarchive(conversation.key)}
              >
                <ArchiveRestore size={18} />
              </button>
            ) : (
              <button
                className="icon-btn spare"
                aria-label="Archive"
                onClick={() => archive(conversation.key)}
              >
                <Archive size={18} />
              </button>
            )}
          </Tip>
        )}
        {!phone && (
          <Tip text={`${details ? 'Hide' : 'Show'} details${keyHint('panel', hotkeys)}`}>
            <button
              className="icon-btn"
              aria-label="Details"
              aria-pressed={details}
              onClick={toggleDetails}
            >
              <PanelRight size={18} />
            </button>
          </Tip>
        )}
        <Popover
          label="More actions"
          align="end"
          trigger={(p) => (
            <button className="icon-btn" aria-label="More actions" {...p}>
              <MoreHorizontal size={18} />
            </button>
          )}
        >
          {(close) => <ChatMenu conversation={conversation} close={close} />}
        </Popover>
      </div>
      {solo && <span className="sr-only">{title}</span>}
    </header>
  )
}

function LaneButton(props: {
  network: string
  accountId: string
  pressed: boolean
  onClick: () => void
}) {
  const network = useNetwork(props.network)
  const name = useStore((s) => viaName(s.accounts, props.accountId, network.name))
  return (
    <button
      className="lane"
      aria-pressed={props.pressed}
      aria-label={`${name} only`}
      title={name}
      onClick={props.onClick}
    >
      <AccountAvatar accountId={props.accountId} size={22} />
    </button>
  )
}
