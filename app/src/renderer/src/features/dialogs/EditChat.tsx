import {
  Archive,
  ArrowDownToLine,
  Bell,
  Pin,
  Plus,
  Tag,
  UserPlus,
  type LucideIcon,
} from 'lucide-react'
import { useMemo } from 'react'
import { Avatar } from '@/components/Avatar'
import { LabelIcon } from '@/components/LabelIcon'
import { Tick } from '@/components/Tick'
import type { Conversation } from '@/lib/merge'
import { useStore } from '@/store'
import { isMentionsOnly, muteFor, onlyMentions, toggleLabel, unmute } from '../chatActions'
import { ChatPreferences } from '../thread-parts/ChatPreferences'
import { GroupTopic } from '../thread-parts/GroupInfo'
import { GroupPhoto } from '../thread-parts/GroupPhoto'
import { PersonPhoto } from '../thread-parts/PersonPhoto'
import { ChatNames } from './ChatDialogs'
import { closeDialog, Empty, Modal, useConversationByKey } from './kit'

/** Everything about one chat that you can change, on one screen. A change counts at once. */
export function EditChatDialog({ chatKey }: { chatKey: string }) {
  const c = useConversationByKey(chatKey)
  const contact = useStore((s) => s.contacts[c?.contactId ?? ''])
  const primary = c?.chats[0]
  const title = c?.title || 'Unnamed chat'
  return (
    <Modal
      label="Edit chat"
      title="Edit chat"
      head={
        c && (
          <div className="edit-chat-head">
            <div className="panel-photo">
              <Avatar name={title} seed={c.contactId ?? c.key} url={c.avatarUrl} size={52} />
              {c.kind !== 'dm' && c.chats.length === 1 && primary?.capabilities.set_avatar && (
                <GroupPhoto chat={primary} hasPhoto={!!c.avatarUrl} />
              )}
            </div>
            <div>
              <h2>
                <bdi>{title}</bdi>
              </h2>
              <p>Edit chat</p>
            </div>
          </div>
        )
      }
      width={500}
      onClose={closeDialog}
      onSubmit={closeDialog}
      foot={
        <button type="submit" className="btn primary">
          Done
        </button>
      }
    >
      {!c || !primary ? (
        <Empty>This chat is no longer here.</Empty>
      ) : (
        <>
          <ChatNames
            conversation={c}
            chatKey={chatKey}
            onSaved={(text) => useStore.getState().showToast(text, { tone: 'done' })}
          />
          {c.kind !== 'dm' && <GroupTopic chat={primary} />}
          {c.kind === 'dm' && contact && <PersonPhoto contact={contact} />}
          <Labels conversation={c} />
          <InInbox conversation={c} />
          <ChatPreferences conversation={c} />
          {c.kind === 'dm' && c.contactId && (
            <button
              type="button"
              className="link-btn panel-merge"
              onClick={() => useStore.getState().openDialog({ type: 'merge', key: c.key })}
            >
              <UserPlus size={14} aria-hidden="true" /> Merge with another contact
            </button>
          )}
        </>
      )}
    </Modal>
  )
}

function Labels({ conversation: c }: { conversation: Conversation }) {
  const all = useStore((s) => s.labels)
  const labels = useMemo(
    () =>
      Object.values(all).sort((a, b) => a.position - b.position || a.name.localeCompare(b.name)),
    [all],
  )
  return (
    <section>
      <h3 className="section-label">Labels</h3>
      <div className="edit-chat-labels">
        {labels.map((l) => (
          <button
            key={l.id}
            type="button"
            className="btn"
            aria-pressed={c.labels.includes(l.id)}
            onClick={() => void toggleLabel(c, l.id)}
          >
            <span style={{ color: l.color }}>
              {l.icon ? (
                <LabelIcon name={l.icon} size={13} />
              ) : (
                <Tag size={13} aria-hidden="true" />
              )}
            </span>
            <span className="truncate">{l.name}</span>
            <Tick />
          </button>
        ))}
        <button
          type="button"
          className="btn"
          onClick={() =>
            useStore
              .getState()
              .openDialog({ type: 'label', chat: { key: c.key, labels: [...c.labels] } })
          }
        >
          <Plus size={13} aria-hidden="true" /> New label…
        </button>
      </div>
    </section>
  )
}

/** Where the chat stands in the list, and when it makes itself heard. */
function InInbox({ conversation: c }: { conversation: Conversation }) {
  const { togglePin, toggleLowPriority, archive, unarchive } = useStore.getState()
  const notify = isMentionsOnly(c) ? 'mentions' : c.muted ? 'off' : 'all'
  return (
    <section>
      <h3 className="section-label">In the inbox</h3>
      <div className="panel-card">
        <label className="field-row">
          <Bell size={15} aria-hidden="true" />
          <span>Notifications</span>
          <select
            className="select"
            value={notify}
            onChange={(e) => {
              if (e.target.value === 'mentions') onlyMentions(c, true)
              else if (e.target.value === 'off') muteFor(c, null)
              else unmute(c)
            }}
          >
            <option value="all">All messages</option>
            {c.kind !== 'dm' && <option value="mentions">Only when I am mentioned</option>}
            <option value="off">Muted</option>
          </select>
        </label>
        <Switch icon={Pin} label="Pin to the top" on={c.pinned} onClick={() => togglePin(c.key)} />
        <Switch
          icon={ArrowDownToLine}
          label="Low priority"
          on={c.lowPriority}
          onClick={() => toggleLowPriority(c.key)}
        />
        <Switch
          icon={Archive}
          label="Archived"
          on={c.archived}
          onClick={() => (c.archived ? unarchive(c.key) : archive(c.key))}
        />
      </div>
    </section>
  )
}

function Switch(props: { icon: LucideIcon; label: string; on: boolean; onClick: () => void }) {
  const { icon: Icon, label, on, onClick } = props
  return (
    <div className="switch-row">
      <Icon size={15} aria-hidden="true" />
      <span>{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        className="switch"
        onClick={onClick}
      >
        <Tick />
      </button>
    </div>
  )
}
