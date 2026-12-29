import {
  Archive,
  Check,
  CheckCheck,
  Clock,
  MessageSquareReply,
  PenLine,
  Phone,
  Sparkles,
  UserRoundPlus,
  Wifi,
} from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import type { Message } from '@/api/types'
import { useCalls } from '@/calls'
import { canCallBack, recordTitle } from '@/calls/text'
import { Avatar } from '@/components/Avatar'
import { OneLine } from '@/components/OneLine'
import { useNow } from '@/hooks/useNow'
import { displayName } from '@/lib/files'
import { healthLines } from '@/lib/health'
import { oneLine } from '@/lib/oneLine'
import type { Conversation } from '@/lib/merge'
import { formatClock, formatMoment, formatRelative } from '@/lib/time'
import { useStore } from '@/store'
import { runChatAction, useAiReady } from './chatActions'
import { FileLine, itemsOf } from './FilesPanel'
import { attempt, Line, LineTool, Section } from './mail/pages/kit'
import { MediaTile } from './MediaTile'
import { PlannedChat } from './TodayAgenda'
import { QuickReply, replyChat } from './TodayReply'
import type { Today } from './useToday'

const SHOWN = 6
const TILES = 9
const FILES = 4

/** What went wrong with the chats, or null. */
export function ChatTrouble({ failed }: { failed: Today['failed'] }) {
  const lines = useAccountTrouble()
  return (
    <>
      {failed.length > 0 && (
        <Section title="Not sent">
          <ul className="mail-lines">
            {failed.map((m) => (
              <PlannedChat key={m.id} m={m} />
            ))}
          </ul>
        </Section>
      )}
      {lines.length > 0 && (
        <Section title="Not connected">
          <ul className="mail-lines">
            {lines.map((line) => (
              <AccountLine key={line.accountId} id={line.accountId} text={line.text} />
            ))}
          </ul>
        </Section>
      )}
    </>
  )
}

/** A connection that drops mostly comes back by itself within this time. */
const PATIENCE = 10 * 60_000

/** Accounts that need the user. */
export function useAccountTrouble() {
  const accounts = useStore((s) => s.accounts)
  const networks = useStore((s) => s.networks)
  const now = useNow()
  return useMemo(
    () =>
      healthLines(
        Object.values(accounts).filter(
          (a) => a.state !== 'transient_disconnect' || now - (a.last_event_at ?? 0) > PATIENCE,
        ),
        networks,
        now,
      ).filter((l) => l.reconnect),
    [accounts, networks, now],
  )
}

function AccountLine({ id, text }: { id: string; text: string }) {
  const account = useStore((s) => s.accounts[id])
  const { signIn, reconnectAccount } = useStore.getState()
  if (!account) return null
  const signedOut = account.state === 'bad_credentials' || account.state === 'logged_out'
  return (
    <Line
      mark={
        <span className="mail-mark warn" aria-hidden="true">
          <Wifi size={17} />
        </span>
      }
      title={text}
      sub={account.custom_name || account.handle || account.display_name}
    >
      <button
        type="button"
        className="btn"
        onClick={() =>
          signedOut ? signIn(account.network, account.aside) : attempt(reconnectAccount(id))
        }
      >
        {signedOut ? 'Sign in' : 'Reconnect'}
      </button>
    </Line>
  )
}

/** Everybody and everything in the chats that waits for the user. */
export function TodayChatSections({ today: t }: { today: Today }) {
  const now = useNow()
  const ai = useAiReady()
  const { setTab, setView, openDialog, markConversationRead, markDone } = useStore.getState()
  return (
    <>
      <ChatLines
        id="today-waiting"
        title="Waiting for your answer"
        list={t.waiting}
        time={(c) => formatRelative(c.lastMessage?.timestamp ?? 0, now)}
        onAll={() => setTab('unanswered')}
        reply
        tools={(c) => (
          <>
            <LineTool icon={Check} label="Done" onClick={() => markDone(c.key)} />
            <LineTool
              icon={Clock}
              label="Remind me later"
              onClick={() => runChatAction(c, 'later')}
            />
            <LineTool icon={Archive} label="Archive" onClick={() => runChatAction(c, 'archive')} />
          </>
        )}
      />
      {t.missed.length > 0 && (
        <Section
          id="today-missed"
          title="Missed calls"
          action={
            <button className="link-btn" onClick={() => setView('calls')}>
              All calls
            </button>
          }
        >
          <ul className="mail-lines">
            {t.missed.map((m) => (
              <MissedLine key={m.call.id} call={m.call} count={m.count} />
            ))}
          </ul>
        </Section>
      )}
      <ChatLines
        title="Somebody mentioned you"
        list={t.mentioned}
        time={(c) => formatRelative(c.lastActivityAt, now)}
        reply
        tools={(c) => (
          <LineTool
            icon={CheckCheck}
            label="Mark as read"
            onClick={() => markConversationRead(c.key)}
          />
        )}
      />
      <ChatLines
        id="today-groups"
        title="New in your groups"
        list={t.groups}
        time={(c) => (c.unread === 1 ? '1 new' : `${c.unread} new`)}
        onAll={() => setTab('groups')}
        tools={(c) => (
          <>
            {ai && (
              <LineTool
                icon={Sparkles}
                label="Summarise"
                onClick={() => openDialog({ type: 'summary', key: c.key })}
              />
            )}
            <LineTool
              icon={CheckCheck}
              label="Mark as read"
              onClick={() => markConversationRead(c.key)}
            />
          </>
        )}
      />
      {t.requests.length > 0 && (
        <ul className="mail-lines">
          <Line
            mark={
              <span className="mail-mark" aria-hidden="true">
                <UserRoundPlus size={17} />
              </span>
            }
            title={
              t.requests.length === 1
                ? '1 message request'
                : `${t.requests.length} message requests`
            }
            sub={<bdi>{t.requests.map((c) => displayName(c.title)).join(', ')}</bdi>}
            onOpen={() => setTab('requests')}
          />
        </ul>
      )}
    </>
  )
}

/** What is good to know, but waits for nobody. */
export function TodayAside({ today: t }: { today: Today }) {
  const now = useNow()
  return (
    <>
      <ChatLines
        title="No answer yet"
        list={t.asked}
        time={(c) => formatRelative(c.lastMessage?.timestamp ?? 0, now)}
      />
      {t.drafts.length > 0 && (
        <Section
          title="Not finished"
          action={
            <button className="link-btn" onClick={() => useStore.getState().setTab('drafts')}>
              See all
            </button>
          }
        >
          <ul className="mail-lines">
            {t.drafts.slice(0, SHOWN).map(({ chat, text }) => (
              <Line
                key={chat.key}
                mark={
                  <span className="mail-mark" aria-hidden="true">
                    <PenLine size={17} />
                  </span>
                }
                title={<bdi>{displayName(chat.title)}</bdi>}
                sub={<bdi>{text}</bdi>}
                onOpen={() => useStore.getState().openConversation(chat.key)}
              />
            ))}
          </ul>
        </Section>
      )}
      <SharedToday media={t.media} files={t.files} />
    </>
  )
}

function SharedToday({ media, files }: { media: Message[]; files: Message[] }) {
  const photos = useMemo(() => itemsOf(media).media, [media])
  const papers = useMemo(() => itemsOf(files).files, [files])
  if (photos.length + papers.length === 0) return null
  const nameOf = (m: Message): string => displayName(m.chat_title || m.sender.name)
  return (
    <Section
      title="Shared today"
      action={
        <button className="link-btn" onClick={() => useStore.getState().setView('files')}>
          All files
        </button>
      }
    >
      {photos.length > 0 && (
        <div className="all-files-grid today-photos">
          {photos.slice(0, TILES).map((item, index) => (
            <MediaTile
              key={`${item.message.id}:${item.message.attachments.indexOf(item.attachment)}`}
              item={item}
              label={`Open ${item.attachment.kind === 'video' ? 'video' : 'photo'} from ${nameOf(item.message)}, ${formatClock(item.message.timestamp)}`}
              onOpen={() => useStore.getState().setLightbox({ items: photos, index })}
            />
          ))}
        </div>
      )}
      {papers.slice(0, FILES).map((item) => (
        <FileLine
          key={`${item.message.id}:${item.message.attachments.indexOf(item.attachment)}`}
          item={item}
          items={papers}
          from={nameOf(item.message)}
        />
      ))}
    </Section>
  )
}

function ChatLines({
  id,
  title,
  list,
  time,
  onAll,
  tools,
  reply,
}: {
  id?: string
  title: string
  list: Conversation[]
  time: (c: Conversation) => string
  /** Opens the same list in the inbox. */
  onAll?: () => void
  tools?: (c: Conversation) => ReactNode
  /** Answering goes on the page itself. */
  reply?: boolean
}) {
  const [more, setMore] = useState(false)
  const [answering, setAnswering] = useState<string | null>(null)
  if (list.length === 0) return null
  const shown = more ? list : list.slice(0, SHOWN)
  return (
    <Section
      id={id}
      title={title}
      action={
        onAll && (
          <button className="link-btn" onClick={onAll}>
            See all
          </button>
        )
      }
    >
      <ul className="mail-lines">
        {shown.flatMap((c) => [
          <Line
            key={c.key}
            mark={
              <Avatar
                name={c.title}
                seed={c.chatIds[0] ?? c.key}
                url={c.avatarUrl}
                size={34}
                networks={c.networks}
              />
            }
            title={<bdi>{displayName(c.title)}</bdi>}
            sub={
              c.lastMessage && (
                <>
                  {c.kind !== 'dm' && `${displayName(c.lastMessage.sender_name)}: `}
                  <OneLine parts={oneLine(c.lastMessage.text)} />
                </>
              )
            }
            time={time(c)}
            onOpen={() => useStore.getState().openConversation(c.key)}
          >
            {reply && replyChat(c) && (
              <LineTool
                icon={MessageSquareReply}
                label="Answer here"
                onClick={() => setAnswering(answering === c.key ? null : c.key)}
              />
            )}
            {tools?.(c)}
          </Line>,
          answering === c.key && (
            <QuickReply key={`${c.key} answer`} c={c} onClose={() => setAnswering(null)} />
          ),
        ])}
      </ul>
      {list.length > shown.length && (
        <button className="btn today-more" onClick={() => setMore(true)}>
          {`Show ${list.length - shown.length} more`}
        </button>
      )}
    </Section>
  )
}

function MissedLine({ call, count }: { call: Message; count: number }) {
  const chat = useStore((s) => s.chats[call.chat_id])
  const busy = useCalls((s) => !!s.mine || !!s.starting)
  const now = useNow()
  const name = displayName(chat?.title || call.chat_title || call.sender.name)
  return (
    <Line
      mark={
        <Avatar
          name={name}
          seed={chat?.contact_id ?? call.chat_id}
          url={chat?.avatar_url}
          size={34}
          networks={[call.network]}
        />
      }
      title={<bdi>{name}</bdi>}
      sub={count > 1 ? `${recordTitle(call)} · ${count} times` : recordTitle(call)}
      time={formatMoment(call.timestamp, now)}
      onOpen={() => void useStore.getState().openMessage(call)}
    >
      {!call.call?.group && canCallBack(chat) && (
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => void useCalls.getState().start(chat.id, !!call.call?.video)}
        >
          <Phone size={14} aria-hidden="true" /> Call back
        </button>
      )}
    </Line>
  )
}
