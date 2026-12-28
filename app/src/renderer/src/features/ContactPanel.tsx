import { Tick } from '@/components/Tick'
import { ChatNumbers } from './stats/ChatNumbers'
import { AccountTag } from '@/components/AccountTag'
import {
  Bell,
  BellOff,
  ChevronRight,
  Copy,
  Eye,
  FolderOpen,
  Forward,
  Pencil,
  Pin,
  PinOff,
  Search,
  Shield,
  ShieldOff,
  Tag,
  Timer,
  Unlink,
  UserMinus,
  UserPlus,
  Volume2,
  X,
} from 'lucide-react'
import { displayName } from '@/lib/files'
import { td } from '@/lib/i18n'
import { MediaTile } from './MediaTile'
import { isVisual } from './viewer/kind'
import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { getClient } from '@/api/session'
import type { Chat, Contact, MergeSuggestion, Person } from '@/api/types'
import { Avatar } from '@/components/Avatar'
import { NetworkBadge, useNetwork } from '@/components/NetworkBadge'
import { labelsOf } from '@/lib/labels'
import { cardOf } from '@/lib/phone'
import { photoOf, type Conversation } from '@/lib/merge'
import { privacyOf } from '@/lib/prefs'
import { playSound, SOUNDS, type SoundId } from '@/lib/sound'
import { useStore } from '@/store'
import type { MediaItem } from '@/store/types'
import { isMentionsOnly, openPersonChat, unblock } from './chatActions'
import { LabelIcon } from './labelIcon'
import { useMembers } from './members'
import { copyText } from './messageActions'
import { GroupLink, GroupTopic } from './thread-parts/GroupInfo'
import { GroupPhoto } from './thread-parts/GroupPhoto'

const MAX_MEDIA = 9
const MEMBERS_SHOWN = 30
const MEMBERS_SEARCH_FROM = 8

export function ContactPanel({
  conversation,
  lane,
}: {
  conversation: Conversation
  /** The chat that is picked in the header, or null for all of them. */
  lane: string | null
}) {
  const contact = useStore((s) =>
    conversation.contactId ? s.contacts[conversation.contactId] : undefined,
  )
  const suggestions = useStore((s) => s.suggestions)
  const suggestion = suggestions.find((s) => !!contact && s.contact_ids.includes(contact.id))
  const { togglePin, toggleMute, openDialog, setSide } = useStore.getState()
  const dm = conversation.kind === 'dm'
  const group = conversation.kind !== 'dm'
  const merged = (contact?.identities.length ?? 0) > 1
  const title = conversation.title || 'Unnamed chat'
  const primary = conversation.chats[0]
  const blocked = conversation.chats.filter((c) => c.blocked)
  const mayUnblock = blocked.some((c) => !c.capabilities.no_unblock)
  const card = dm && contact ? cardOf(contact.identities) : null

  return (
    <aside className="panel scroll" aria-label="Details">
      <div className="panel-person">
        <div className="panel-photo">
          <Avatar
            name={title}
            seed={conversation.contactId ?? conversation.key}
            url={photoOf(conversation, lane, contact)}
            size={88}
            zoom
          />
          {group && primary?.capabilities.set_avatar && conversation.chats.length === 1 && (
            <GroupPhoto chat={primary} hasPhoto={!!conversation.avatarUrl} />
          )}
        </div>
        <h2>
          <span>{title}</span>
          <button
            className="icon-btn small"
            aria-label="Rename"
            title="Rename"
            onClick={() => openDialog({ type: 'rename', key: conversation.key })}
          >
            <Pencil size={13} />
          </button>
        </h2>
        {card?.phones.map(({ number }) => (
          <button
            key={number}
            type="button"
            className="panel-phone"
            aria-label={`Copy ${number}`}
            title="Copy"
            onClick={() => copyText(number)}
          >
            <bdi>{number}</bdi>
            <Copy size={13} aria-hidden="true" />
          </button>
        ))}
        <PersonLine
          conversation={conversation}
          merged={merged}
          accounts={contact?.identities.length}
        />
      </div>
      <div className="panel-actions">
        <button className="panel-action" onClick={() => togglePin(conversation.key)}>
          {conversation.pinned ? <PinOff size={17} /> : <Pin size={17} />}
          <span>{conversation.pinned ? 'Unpin' : 'Pin'}</span>
        </button>
        <button className="panel-action" onClick={() => toggleMute(conversation.key)}>
          {conversation.muted ? <Bell size={17} /> : <BellOff size={17} />}
          <span>{conversation.muted ? 'Unmute' : 'Mute'}</span>
        </button>
        <button
          className="panel-action"
          title="Search in chat"
          onClick={() => setSide({ type: 'find' })}
        >
          <Search size={17} />
          <span>Search</span>
        </button>
        {card && (
          <button
            className="panel-action"
            title="Forward contact"
            onClick={() => openDialog({ type: 'share-contact', contact: card })}
          >
            <Forward size={17} />
            <span>Forward</span>
          </button>
        )}
      </div>
      {group && primary && <GroupTopic chat={primary} />}
      {blocked.length > 0 && (
        <section className="panel-note">
          {mayUnblock ? (
            <>
              <p>You blocked this contact.</p>
              <button className="btn" onClick={() => unblock(conversation)}>
                Unblock
              </button>
            </>
          ) : (
            <p>You blocked this contact. You can only undo that in the network’s own app.</p>
          )}
        </section>
      )}
      <Preferences conversation={conversation} />
      {dm && contact && (
        <section>
          <h3 className="section-label">Accounts</h3>
          <Identities contact={contact} chats={conversation.chats} />
          <button
            className="link-btn panel-merge"
            onClick={() => openDialog({ type: 'merge', key: conversation.key })}
          >
            <UserPlus size={14} aria-hidden="true" /> Merge with another contact
          </button>
        </section>
      )}
      {dm && contact && suggestion && <Suggestion suggestion={suggestion} contact={contact} />}
      {group && primary && <Members key={primary.id} chat={primary} conversation={conversation} />}
      <SharedMedia chatIds={conversation.chatIds} />
      <ChatNumbers key={conversation.key} conversation={conversation} />
    </aside>
  )
}

function PersonLine({
  conversation,
  merged,
  accounts,
}: {
  conversation: Conversation
  merged: boolean
  accounts?: number
}) {
  const primary = conversation.chats[0]
  const { name } = useNetwork(primary?.network ?? '')
  const { people } = useMembers(conversation.kind === 'dm' ? null : (primary?.id ?? null))
  if (merged) return <span>{accounts} accounts, one conversation</span>
  if (conversation.kind === 'dm') return <span>{name}</span>
  const kind = conversation.kind === 'channel' ? 'Channel' : 'Group'
  return (
    <span>
      {kind} on {name}
      {people ? ` · ${people.length} ${people.length === 1 ? 'member' : 'members'}` : ''}
    </span>
  )
}

function LabelsRow({ conversation }: { conversation: Conversation }) {
  const labelsById = useStore((s) => s.labels)
  const labels = useMemo(
    () => labelsOf(conversation.labels, labelsById),
    [conversation.labels, labelsById],
  )
  return (
    <button
      type="button"
      className="field-row panel-labels"
      onClick={() => useStore.getState().openDialog({ type: 'labels', key: conversation.key })}
    >
      <Tag size={15} aria-hidden="true" />
      <span>Labels</span>
      <span className="panel-value">
        {labels.length === 0
          ? 'Add'
          : labels.map((l) => (
              <span key={l.id} className="label-chip">
                <LabelIcon label={l} size={11} />
                <span className="truncate">{l.name}</span>
              </span>
            ))}
      </span>
      <ChevronRight size={14} aria-hidden="true" />
    </button>
  )
}

function durationLabel(seconds: number): string {
  if (seconds < 3600) return `${Math.round(seconds / 60)} minutes`
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} hours`
  const days = Math.round(seconds / 86_400)
  return days === 1 ? '24 hours' : `${days} days`
}

function Preferences({ conversation: c }: { conversation: Conversation }) {
  const incognito = useStore((s) => !privacyOf(s.prefs, c.key).receipts)
  const typing = useStore((s) => privacyOf(s.prefs, c.key).typing)
  const sound = useStore((s) => s.prefs.chats[c.key]?.sound ?? '')
  const globalSound = useStore((s) => s.prefs.sound)
  const { setChatPref, toggleIncognito, changeChat } = useStore.getState()
  const timers = c.chats.filter((chat) => (chat.capabilities.disappearing?.length ?? 0) > 0)

  return (
    <section>
      <h3 className="section-label">This chat</h3>
      <div className="panel-card">
        <LabelsRow conversation={c} />
        <div className="switch-row">
          <Eye size={15} aria-hidden="true" />
          <span className="switch-text">
            <span>Read privately</span>
            <span>
              {incognito && typing
                ? 'Others do not see that you read, but do see that you type.'
                : 'Others do not see that you read or type.'}
            </span>
          </span>
          <button
            role="switch"
            aria-checked={incognito}
            aria-label="Read privately"
            className="switch"
            onClick={() => toggleIncognito(c.key)}
          >
            <Tick />
          </button>
        </div>
        <label className="field-row">
          <Volume2 size={15} aria-hidden="true" />
          <span>Notification sound</span>
          <select
            className="select"
            value={sound}
            onChange={(e) => {
              const value = e.target.value as SoundId | ''
              setChatPref(c.key, { sound: value || undefined })
              playSound(value || globalSound)
            }}
          >
            <option value="">Default</option>
            {SOUNDS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        {timers.map((chat) => (
          <DisappearingRow
            key={chat.id}
            chat={chat}
            named={timers.length > 1}
            onChange={(seconds) =>
              void changeChat(
                getClient().setDisappearing(chat.id, seconds),
                seconds === 0
                  ? 'Messages stay for good'
                  : `Messages disappear after ${durationLabel(seconds)}`,
              )
            }
          />
        ))}
      </div>
      {c.kind !== 'dm' && isMentionsOnly(c) && (
        <p className="panel-hint">You only get notified when someone mentions you.</p>
      )}
    </section>
  )
}

function DisappearingRow(props: {
  chat: Chat
  named: boolean
  onChange: (seconds: number) => void
}) {
  const { chat } = props
  const { name } = useNetwork(chat.network)
  const options = chat.capabilities.disappearing ?? []
  const values = options.includes(chat.disappearing) ? options : [...options, chat.disappearing]
  return (
    <label className="field-row">
      <Timer size={15} aria-hidden="true" />
      <span>{props.named ? `Disappearing messages on ${name}` : 'Disappearing messages'}</span>
      <select
        className="select"
        value={chat.disappearing}
        onChange={(e) => props.onChange(Number(e.target.value))}
      >
        <option value={0}>Off</option>
        {values
          .filter((v) => v > 0)
          .sort((a, b) => a - b)
          .map((v) => (
            <option key={v} value={v}>
              {durationLabel(v)}
            </option>
          ))}
      </select>
    </label>
  )
}

function Identities({ contact, chats }: { contact: Contact; chats: Chat[] }) {
  const canSplit = contact.identities.length > 1
  return (
    <ul className="identities">
      {contact.identities.map((identity) => {
        const here = chats.filter((c) => c.network === identity.network)
        const alone = contact.identities.filter((i) => i.network === identity.network).length === 1
        return (
          <Identity
            key={`${identity.account_id}:${identity.remote_id}`}
            network={identity.network}
            // The accounts of yours this person writes with here.
            accountIds={
              alone && here.length > 0
                ? [...new Set(here.map((c) => c.account_id))]
                : [identity.account_id]
            }
            name={identity.name}
            handle={identity.handle}
            onUnmerge={
              canSplit
                ? () => {
                    const { unmerge, showToast } = useStore.getState()
                    unmerge(contact.id, identity).then(
                      () => showToast('Split into separate contacts'),
                      () => showToast('Could not unmerge', { tone: 'error' }),
                    )
                  }
                : undefined
            }
          />
        )
      })}
    </ul>
  )
}

function Identity(props: {
  network: string
  accountIds: string[]
  name: string
  handle?: string
  onUnmerge?: () => void
}) {
  const { name: networkName } = useNetwork(props.network)
  const shown = props.name || props.handle || networkName
  return (
    <li>
      <NetworkBadge id={props.network} size={22} />
      <span className="identity-text">
        <span className="truncate">{shown}</span>
        <span className="truncate">
          {networkName}
          {props.handle && props.handle !== shown ? ` · ${props.handle}` : ''}
        </span>
        {props.accountIds.map((id) => (
          <AccountTag key={id} accountId={id} />
        ))}
      </span>
      {props.onUnmerge && (
        <button
          type="button"
          className="icon-btn small identity-unmerge"
          aria-label={`Unmerge ${networkName} account ${shown}`}
          title="Unmerge"
          onClick={props.onUnmerge}
        >
          <Unlink size={13} aria-hidden="true" />
        </button>
      )}
      {props.handle && (
        <button
          type="button"
          className="icon-btn small identity-copy"
          aria-label={`Copy ${props.handle}`}
          title="Copy"
          onClick={() => copyText(props.handle ?? '')}
        >
          <Copy size={13} aria-hidden="true" />
        </button>
      )}
    </li>
  )
}

function Suggestion({ suggestion, contact }: { suggestion: MergeSuggestion; contact: Contact }) {
  const otherId = suggestion.contact_ids.find((id) => id !== contact.id)
  const other = useStore((s) => (otherId ? s.contacts[otherId] : undefined))
  const identity = other?.identities[0]
  const { name: networkName } = useNetwork(identity?.network ?? '')
  const { mergeContacts, dismissSuggestion, showToast } = useStore.getState()
  if (!other) return null
  const handle = identity?.handle
  const name = other.display_name || identity?.name || handle || 'Unknown'
  return (
    <section className="suggestion">
      <p>
        Is <b>{name}</b>
        {networkName && ` on ${networkName}`} the same person?
      </p>
      <span>
        {td(suggestion.reason)}
        {handle && handle !== name && (
          <>
            {' · '}
            <bdi>{handle}</bdi>
          </>
        )}
      </span>
      <div>
        <button
          className="btn primary"
          onClick={() =>
            void mergeContacts([contact.id, other.id]).catch(() =>
              showToast('Could not merge', { tone: 'error' }),
            )
          }
        >
          Merge
        </button>
        <button className="btn" onClick={() => void dismissSuggestion(suggestion.id)}>
          Keep separate
        </button>
      </div>
    </section>
  )
}

function Members({ chat, conversation }: { chat: Chat; conversation: Conversation }) {
  const { people, failed, reload } = useMembers(chat.id)
  const dialog = useStore((s) => s.dialog)
  const [query, setQuery] = useState('')
  const [all, setAll] = useState(false)
  const caps = chat.capabilities

  // The add dialog changes the group, so look again once it closes.
  const [wasAdding, setWasAdding] = useState(false)
  useEffect(() => {
    const adding = dialog?.type === 'add-member'
    if (wasAdding && !adding) reload()
    setWasAdding(adding)
  }, [dialog, wasAdding, reload])

  const me = people?.find((p) => p.is_me)
  const anyAdmin = people?.some((p) => p.admin) ?? false
  const mayRemove = caps.remove_members && (!anyAdmin || !!me?.admin)
  const mayAppoint = !!caps.set_admins && !!me?.admin

  const shown = useMemo(() => {
    const list = [...(people ?? [])].sort(
      (a, b) =>
        Number(!!b.is_me) - Number(!!a.is_me) ||
        Number(!!b.admin) - Number(!!a.admin) ||
        a.name.localeCompare(b.name),
    )
    const q = query.trim().toLowerCase()
    return q ? list.filter((p) => `${p.name} ${p.handle ?? ''}`.toLowerCase().includes(q)) : list
  }, [people, query])
  const visible = all || query ? shown : shown.slice(0, MEMBERS_SHOWN)

  const remove = (person: Person): void => {
    useStore.getState().openDialog({
      type: 'confirm',
      title: `Remove ${person.name}?`,
      text: `${person.name} leaves ${conversation.title}. They can be added again later.`,
      action: 'Remove',
      danger: true,
      run: async () => {
        const ok = await useStore
          .getState()
          .changeChat(getClient().removeMember(chat.id, person.id), `${person.name} was removed`)
        if (ok) reload()
      },
    })
  }

  const setAdmin = (person: Person, admin: boolean): void => {
    useStore.getState().openDialog({
      type: 'confirm',
      title: admin ? `Make ${person.name} admin?` : `Take admin away from ${person.name}?`,
      text: admin
        ? 'Admins can add and remove people and change the group.'
        : `${person.name} stays in the group as a member.`,
      action: admin ? 'Make admin' : 'Take away',
      danger: !admin,
      run: async () => {
        const ok = await useStore
          .getState()
          .changeChat(
            getClient().setAdmin(chat.id, person.id, admin),
            admin ? `${person.name} is admin now` : `${person.name} is no longer admin`,
          )
        if (ok) reload()
      },
    })
  }

  return (
    <section>
      <div className="section-head">
        <h3 className="section-label">Members{people ? ` · ${people.length}` : ''}</h3>
        {caps.invite && (
          <button
            className="link-btn"
            onClick={() => useStore.getState().openDialog({ type: 'add-member', chatId: chat.id })}
          >
            <UserPlus size={13} aria-hidden="true" /> Add
          </button>
        )}
      </div>
      {caps.invite_link && (!anyAdmin || me?.admin) && <GroupLink chat={chat} />}
      {(people?.length ?? 0) > MEMBERS_SEARCH_FROM && (
        <label className="side-field member-search">
          <Search size={14} aria-hidden="true" />
          <input
            value={query}
            placeholder="Search members"
            aria-label="Search members"
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button aria-label="Clear search" onClick={() => setQuery('')}>
              <X size={13} />
            </button>
          )}
        </label>
      )}
      {!people && !failed && <span className="panel-hint">Loading members…</span>}
      {failed && (
        <span className="panel-hint">
          Could not load the members.{' '}
          <button className="link-btn" onClick={reload}>
            Try again
          </button>
        </span>
      )}
      {people && shown.length === 0 && (
        <span className="panel-hint">Nobody matches “{query}”.</span>
      )}
      <ul className="members">
        {visible.map((p) => (
          <li key={p.id}>
            <Avatar name={p.name} seed={p.id} url={p.avatar_url} size={32} zoom />
            <MemberName person={p} accountId={chat.account_id} />
            {p.is_me && <span className="member-role">You</span>}
            {p.admin && <span className="member-role">Admin</span>}
            {(mayAppoint || mayRemove) && !p.is_me && (
              <span className="member-tools">
                {mayAppoint && (
                  <button
                    className="icon-btn small"
                    aria-label={p.admin ? `Take admin away from ${p.name}` : `Make ${p.name} admin`}
                    title={p.admin ? 'Take admin away' : 'Make admin'}
                    onClick={() => setAdmin(p, !p.admin)}
                  >
                    {p.admin ? <ShieldOff size={14} /> : <Shield size={14} />}
                  </button>
                )}
                {mayRemove && (
                  <button
                    className="icon-btn small member-remove"
                    aria-label={`Remove ${p.name}`}
                    title="Remove from group"
                    onClick={() => remove(p)}
                  >
                    <UserMinus size={14} />
                  </button>
                )}
              </span>
            )}
          </li>
        ))}
      </ul>
      {!all && !query && shown.length > MEMBERS_SHOWN && (
        <button className="link-btn panel-merge" onClick={() => setAll(true)}>
          Show all {shown.length}
        </button>
      )}
    </section>
  )
}

/** Name of a member. A click opens the chat with that person. */
function MemberName({ person, accountId }: { person: Person; accountId: string }) {
  const [busy, setBusy] = useState(false)
  const text = (
    <>
      <span className="truncate">
        <bdi>{displayName(person.name)}</bdi>
      </span>
      {person.handle && person.handle !== person.name && (
        <span className="truncate">{person.handle}</span>
      )}
    </>
  )
  if (person.is_me) return <span className="member-text">{text}</span>
  const open = (): void => {
    if (busy) return
    setBusy(true)
    void openPersonChat(accountId, person.id).finally(() => setBusy(false))
  }
  return (
    <button
      type="button"
      className="member-text member-open"
      title={`Chat with ${displayName(person.name)}`}
      onClick={open}
    >
      {text}
    </button>
  )
}

function SharedMedia({ chatIds }: { chatIds: string[] }) {
  // Only of these chats: a message in another one changes nothing here.
  const lists = useStore(useShallow((s) => chatIds.map((id) => s.messages[id])))
  const media = useMemo(() => {
    const found: MediaItem[] = []
    for (const list of lists) {
      for (const message of list ?? []) {
        if (message.deleted || message.status === 'pending') continue
        for (const attachment of message.attachments) {
          if (isVisual(attachment)) found.push({ attachment, message })
        }
      }
    }
    return found.sort((a, b) => b.message.timestamp - a.message.timestamp)
  }, [lists])
  const preview = media.slice(0, MAX_MEDIA)
  const seeAll = (): void => useStore.getState().setSide({ type: 'files' })
  return (
    <section>
      <div className="section-head">
        <h3 className="section-label">Shared</h3>
        <button className="link-btn" onClick={seeAll}>
          See all
        </button>
      </div>
      {preview.length > 0 ? (
        <div className="media-grid">
          {preview.map((item, index) => (
            <MediaTile
              // The same photo sent twice is one file, so its id alone is not unique.
              key={`${item.message.id}:${index}`}
              item={item}
              label={`Open ${item.attachment.kind === 'video' ? 'video' : item.attachment.name || 'image'}`}
              onOpen={() => useStore.getState().setLightbox({ items: media, index })}
            />
          ))}
        </div>
      ) : (
        <button className="panel-link" onClick={seeAll}>
          <FolderOpen size={16} aria-hidden="true" />
          <span>Photos, links and files</span>
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      )}
    </section>
  )
}
