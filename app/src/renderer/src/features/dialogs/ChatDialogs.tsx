import { Tick } from '@/components/Tick'
import { Search, Users, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { getClient } from '@/api/session'
import type { Account, Chat, ContactCard, GroupSpec, Message, Person } from '@/api/types'
import { AccountAvatar } from '@/components/AccountAvatar'
import { Avatar } from '@/components/Avatar'
import { NetworkBadge, useNetwork } from '@/components/NetworkBadge'
import { useAllConversations } from '@/hooks/useConversations'
import { photoProblem } from '../thread-parts/GroupPhoto'
import { accountLabel } from '@/lib/accounts'
import { newTxnId } from '@/lib/id'
import { isComposing } from '@/lib/keys'
import type { Conversation } from '@/lib/merge'
import { joinNames, networkInfo } from '@/lib/networks'
import { useStore } from '@/store'
import { conversationByKey } from '@/store/selectors'
import { T3CODE } from '../coder/useCoder'
import { JOINS, JoinForm } from './GroupDialogs'
import { NewCoderDialog } from '../coder/CoderDialogs'
import { matches } from '../commands'
import {
  focusSubmit,
  useConversationByKey,
  Buttons,
  Empty,
  ErrorLine,
  Loading,
  Modal,
  clip,
  closeDialog,
  errorMessage,
  useAction,
} from './kit'
import { ChatPicker, PersonPicker, usePeople } from './Pickers'

// ---- merge ---------------------------------------------------------------------------------

export function MergeDialog({ chatKey }: { chatKey: string }) {
  const own = useConversationByKey(chatKey)
  const all = useAllConversations()
  const contacts = useStore((s) => s.contacts)
  const networks = useStore((s) => s.networks)
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const { busy, error, run } = useAction()

  const people = useMemo(
    () =>
      all.filter(
        (c) =>
          c.kind === 'dm' &&
          c.contactId &&
          c.contactId !== own?.contactId &&
          (!query.trim() ||
            matches(query, c.title) ||
            (contacts[c.contactId]?.identities ?? []).some(
              (i) => matches(query, i.name) || matches(query, i.handle ?? ''),
            )),
      ),
    [all, own?.contactId, contacts, query],
  )

  if (!own?.contactId) {
    return (
      <Modal
        label="Merge contacts"
        title="Merge contacts"
        width={400}
        onClose={closeDialog}
        onSubmit={closeDialog}
        foot={
          <button type="submit" className="btn primary">
            Close
          </button>
        }
      >
        <Empty>
          Open a chat with one person first. Then you can merge it with another contact.
        </Empty>
      </Modal>
    )
  }

  const other = picked ? contacts[picked] : undefined
  const identities = [...(contacts[own.contactId]?.identities ?? []), ...(other?.identities ?? [])]

  const merge = (): void => {
    if (!own.contactId || !picked) return
    const ids = [own.contactId, picked]
    void run(async () => {
      await useStore.getState().mergeContacts(ids)
      closeDialog()
      useStore.getState().showToast('Merged into one conversation', { tone: 'done' })
    }, 'Could not merge. Nothing was changed.')
  }

  return (
    <Modal
      label={`Merge ${own.title} with another contact`}
      title={`Merge ${own.title} with`}
      sub="Their chats become one conversation. Nothing changes on the networks themselves."
      width={480}
      fill
      onClose={closeDialog}
      onSubmit={merge}
      busy={busy}
      error={error}
      foot={
        <Buttons
          onClose={closeDialog}
          label="Merge"
          busy={busy}
          busyLabel="Merging…"
          disabled={!picked}
        />
      }
    >
      <label className="palette-input">
        <Search size={16} aria-hidden="true" />
        <input
          data-autofocus
          value={query}
          placeholder="Search people…"
          aria-label="Search people"
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <div className="dlg-scroll scroll">
        <div className="palette-list">
          {people.slice(0, 150).map((c) => (
            <button
              key={c.key}
              type="button"
              className="palette-row"
              aria-pressed={picked === c.contactId}
              onClick={() => {
                setPicked(c.contactId ?? null)
                focusSubmit()
              }}
            >
              <Avatar name={c.title} seed={c.contactId} url={c.avatarUrl} size={28} />
              <span className="palette-label truncate">{c.title}</span>
              <span className="palette-hint">
                {joinNames(c.networks.map((id) => networkInfo(networks, id).name))}
              </span>
            </button>
          ))}
          {people.length > 150 && (
            <p className="dlg-hint">Showing 150 of {people.length}. Type to narrow it down.</p>
          )}
          {people.length === 0 && <Empty>No one matches.</Empty>}
        </div>
      </div>
      {other && (
        <div className="dlg-preview" aria-live="polite">
          <span className="section-label">After merging</span>
          <div className="dlg-preview-head">
            <Avatar name={own.title} seed={own.contactId} url={own.avatarUrl} size={32} />
            <b className="truncate">{own.title}</b>
          </div>
          <ul>
            {identities.map((i) => (
              <li key={`${i.account_id}:${i.remote_id}`}>
                <NetworkBadge id={i.network} size={16} />
                <span className="truncate">{i.name}</span>
                {i.handle && <span className="dlg-meta truncate">{i.handle}</span>}
              </li>
            ))}
          </ul>
          <p className="dlg-meta">
            The name “{own.title}” stays. You can undo a merge later from the contact details.
          </p>
        </div>
      )}
    </Modal>
  )
}

// ---- new chat ------------------------------------------------------------------------------

function phoneBased(network: string): boolean {
  return ['whatsapp', 'signal', 'gmessages'].includes(network)
}

function lookupHint(network: string, name: string): string {
  return phoneBased(network)
    ? `Pick someone below, or type a phone number with the country code to find someone on ${name}.`
    : `Pick someone below, or type a name or username to find someone on ${name}.`
}

function specLabel(type: string): string {
  return type === 'group'
    ? 'Group'
    : type.charAt(0).toUpperCase() + type.slice(1).replace(/_/g, ' ')
}

function usable(account: Account): boolean {
  return account.state === 'connected' || account.state === 'backfilling'
}

function AccountChips({
  accounts,
  value,
  onChange,
}: {
  accounts: Account[]
  value: string
  onChange: (id: string) => void
}) {
  if (accounts.length < 2) return null
  return (
    <div className="dlg-chips" role="group" aria-label="Account">
      {accounts.map((a) => (
        <button
          key={a.id}
          type="button"
          className="chip"
          aria-pressed={a.id === value}
          onClick={() => onChange(a.id)}
        >
          <AccountAvatar accountId={a.id} size={20} />
          <span className="truncate">{accountLabel(a)}</span>
        </button>
      ))}
    </div>
  )
}

function openStartedChat(chat: Chat): void {
  const s = useStore.getState()
  s.adoptChats([chat])
  s.closeDialog()
  s.openChat(chat.id)
}

export function NewChatDialog() {
  const accountMap = useStore((s) => s.accounts)
  const networks = useStore((s) => s.networks)
  const activeAccount = useStore((s) => {
    const key = s.activeKey
    const c = key ? conversationByKey(s, key, Date.now()) : null
    return c?.chats[0]?.account_id
  })
  // The chats of T3 Code are agents: those start with a task, in a dialog of their own.
  const all = useMemo(
    () => Object.values(accountMap).filter((a) => a.network !== T3CODE),
    [accountMap],
  )
  const hasCoder = useMemo(
    () => Object.values(accountMap).some((a) => a.network === T3CODE && usable(a)),
    [accountMap],
  )
  const ready = useMemo(() => all.filter(usable), [all])
  const [mode, setMode] = useState<'dm' | 'group' | 'join'>('dm')
  const [accountId, setAccountId] = useState<string | null>(
    () => (ready.find((a) => a.id === activeAccount) ?? ready[0])?.id ?? null,
  )
  const [specs, setSpecs] = useState<Record<string, GroupSpec[]> | null>(null)
  const [unknown, setUnknown] = useState(false)
  const { busy, error, setError, run } = useAction()

  useEffect(() => {
    if (mode !== 'group' || specs || unknown) return
    let live = true
    let missed = 0
    void Promise.all(
      ready.map(
        async (a) =>
          [
            a.id,
            await getClient()
              .groupSpecs(a.id)
              .catch(() => {
                missed += 1
                return []
              }),
          ] as const,
      ),
    ).then((pairs) => {
      if (!live) return
      // Without a single answer it is not known, which is something else than that none can.
      if (missed > 0 && missed === pairs.length) setUnknown(true)
      else setSpecs(Object.fromEntries(pairs))
    })
    return () => {
      live = false
    }
  }, [mode, specs, ready, unknown])

  const groupAccounts = useMemo(
    () => (specs ? ready.filter((a) => (specs[a.id]?.length ?? 0) > 0) : []),
    [specs, ready],
  )
  const joining = useMemo(() => ready.filter((a) => JOINS.includes(a.network)), [ready])
  const choices = { dm: ready, group: groupAccounts, join: joining }[mode]
  const account = choices.find((a) => a.id === accountId) ?? choices[0] ?? null
  const info = account ? networkInfo(networks, account.network) : null

  const switchMode = (next: typeof mode): void => {
    setMode(next)
    setError(null)
  }

  const header = (
    <>
      <div className="dlg-tabs" role="tablist" aria-label="Kind of chat">
        {(joining.length > 0 ? (['dm', 'group', 'join'] as const) : (['dm', 'group'] as const)).map(
          (m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              onClick={() => switchMode(m)}
            >
              {{ dm: 'One person', group: 'Group', join: 'With a link' }[m]}
            </button>
          ),
        )}
        {hasCoder && (
          <button
            type="button"
            role="tab"
            aria-selected={false}
            onClick={() => useStore.getState().openDialog({ type: 'new-coder' })}
          >
            Agent
          </button>
        )}
      </div>
    </>
  )

  const noAccounts = ready.length === 0
  const title = 'New chat'

  if (noAccounts && hasCoder) return <NewCoderDialog />
  if (noAccounts) {
    return (
      <Modal
        label={title}
        title={title}
        width={420}
        onClose={closeDialog}
        onSubmit={closeDialog}
        foot={
          <button type="submit" className="btn primary">
            Close
          </button>
        }
      >
        <Empty>
          {all.length === 0
            ? 'Add an account first. Then you can start a chat.'
            : 'None of your accounts is connected right now. Reconnect one in Settings, then try again.'}
        </Empty>
      </Modal>
    )
  }

  const start = (person: Person): void => {
    if (!account) return
    void run(async () => {
      const chat = await getClient().startChat(account.id, person.id)
      openStartedChat(chat)
    }, `Could not start a chat with ${person.name}.`)
  }

  return (
    <Modal
      label={title}
      title={title}
      sub={
        info &&
        {
          dm: lookupHint(info.id, info.name),
          group: 'Choose who is in it. People see each other in the group.',
          join: 'Join a group or channel that somebody sent you a link of.',
        }[mode]
      }
      width={480}
      fill
      onClose={closeDialog}
      onSubmit={undefined}
      busy={busy}
      error={error}
      foot={
        mode === 'dm' ? (
          <button type="button" className="btn" onClick={closeDialog}>
            Cancel
          </button>
        ) : null
      }
    >
      {header}
      {mode === 'group' && !specs && !unknown && (
        <Loading text="Checking which accounts can make groups…" />
      )}
      {mode === 'group' && unknown && (
        <div className="dlg-pad">
          <ErrorLine text="Could not check which accounts can make groups." />
          <button type="button" className="btn" onClick={() => setUnknown(false)}>
            Try again
          </button>
        </div>
      )}
      {mode === 'group' && specs && groupAccounts.length === 0 && (
        <Empty>
          None of your accounts can create groups from Atrium.
          <br />
          You can still start a group in the network’s own app.
        </Empty>
      )}
      {choices.length > 0 && account && (
        <>
          <AccountChips accounts={choices} value={account.id} onChange={setAccountId} />
          {mode === 'dm' ? (
            <DirectPicker key={account.id} account={account} busy={busy} onPick={start} />
          ) : mode === 'join' ? (
            <JoinForm key={account.id} account={account} />
          ) : (
            <GroupForm
              key={account.id}
              account={account}
              specs={specs?.[account.id] ?? []}
              onClose={closeDialog}
            />
          )}
        </>
      )}
    </Modal>
  )
}

function DirectPicker({
  account,
  busy,
  onPick,
}: {
  account: Account
  busy: boolean
  onPick: (person: Person) => void
}) {
  const people = usePeople(account.id)
  return (
    <PersonPicker
      accountId={account.id}
      people={people}
      mode="single"
      disabled={busy}
      placeholder="Search by name, number or username…"
      onPick={onPick}
    />
  )
}

function GroupForm({
  account,
  specs,
  onClose,
}: {
  account: Account
  specs: GroupSpec[]
  onClose: () => void
}) {
  const info = useNetwork(account.network)
  const people = usePeople(account.id)
  const [type, setType] = useState(specs[0]?.type ?? 'group')
  const spec = specs.find((s) => s.type === type) ?? specs[0]
  const [name, setName] = useState('')
  const [photo, setPhoto] = useState<File | null>(null)
  const [members, setMembers] = useState<Person[]>([])
  const { busy, error, run } = useAction()
  const ids = useMemo(() => new Set(members.map((m) => m.id)), [members])

  if (!spec) return null
  const min = spec.min_people
  const max = spec.max_people
  const nameOk = !spec.name_needed || name.trim() !== ''
  const countOk = members.length >= min && (!max || members.length <= max)
  const needs = [
    spec.name_needed && !name.trim() && 'a name',
    members.length < min && `at least ${min} ${min === 1 ? 'person' : 'people'}`,
  ].filter(Boolean)

  const toggle = (person: Person): void =>
    setMembers((list) =>
      list.some((m) => m.id === person.id)
        ? list.filter((m) => m.id !== person.id)
        : max && list.length >= max
          ? list
          : [...list, person],
    )

  const create = (): void => {
    if (!nameOk || !countOk) return
    void run(async () => {
      const chat = await getClient().createGroup(account.id, {
        type: spec.type,
        name: name.trim(),
        people: members.map((m) => m.id),
      })
      let made = chat
      if (photo && spec.avatar_used) {
        // The group exists now, so a photo that fails is a small thing, not a failed group.
        made = await getClient()
          .setChatAvatar(chat.id, photo)
          .catch(() => {
            useStore
              .getState()
              .showToast('The group is made, but the photo was not set', { tone: 'error' })
            return chat
          })
      }
      openStartedChat(made)
    }, 'Could not create the group. Try again.')
  }

  return (
    <div className="dlg-group">
      <div className="dlg-pad">
        {specs.length > 1 && (
          <label className="when-field">
            <span>Kind</span>
            <select className="input" value={type} onChange={(e) => setType(e.target.value)}>
              {specs.map((s) => (
                <option key={s.type} value={s.type}>
                  {specLabel(s.type)}
                </option>
              ))}
            </select>
          </label>
        )}
        {spec.name_used && (
          <label className="when-field">
            <span>Name{!spec.name_needed && ' (optional)'}</span>
            <input
              className="input"
              value={name}
              maxLength={100}
              placeholder={`What should ${info.name} call it?`}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !isComposing(e.nativeEvent)) {
                  e.preventDefault()
                  create()
                }
              }}
            />
          </label>
        )}
        {spec.avatar_used && (
          <label className="when-field">
            <span>Photo (optional)</span>
            <input
              className="input"
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null
                const problem = file && photoProblem(file)
                if (problem) useStore.getState().showToast(problem, { tone: 'error' })
                setPhoto(problem ? null : file)
                if (problem) e.target.value = ''
              }}
            />
          </label>
        )}
        <p className="dlg-meta">
          {info.name} needs {spec.name_needed ? 'a name and ' : ''}at least {min}{' '}
          {min === 1 ? 'person' : 'people'}
          {max ? `, up to ${max}` : ''}.
          {spec.avatar_used ? '' : ' You can set a group photo afterwards, in the details panel.'}
        </p>
        {members.length > 0 && (
          <ul className="dlg-chips" aria-label="Members">
            {members.map((m) => (
              <li key={m.id} className="chip">
                <span className="truncate">{m.name}</span>
                <button type="button" aria-label={`Remove ${m.name}`} onClick={() => toggle(m)}>
                  <X size={12} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <PersonPicker
        accountId={account.id}
        people={people}
        mode="multi"
        selected={ids}
        disabled={busy}
        placeholder="Add people by name, number or username…"
        onPick={toggle}
      />
      {error && (
        <p className="dlg-error" role="alert">
          {error}
        </p>
      )}
      <div className="dlg-foot inline">
        <span className="dlg-extra">
          {needs.length > 0 ? `Still needed: ${needs.join(' and ')}` : `${members.length} selected`}
        </span>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={busy || !nameOk || !countOk}
          onClick={create}
        >
          <Users size={15} /> {busy ? 'Creating…' : 'Create group'}
        </button>
      </div>
    </div>
  )
}

// ---- add member ----------------------------------------------------------------------------

export function AddMemberDialog({ chatId }: { chatId: string }) {
  const chat = useStore((s) => s.chats[chatId])
  const people = usePeople(chat?.account_id ?? null)
  const [members, setMembers] = useState<Set<string>>(new Set())
  const [chosen, setChosen] = useState<Person[]>([])
  const { busy, error, run } = useAction()

  useEffect(() => {
    let live = true
    void getClient()
      .members(chatId)
      .then((list) => live && setMembers(new Set(list.map((p) => p.id))))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [chatId])

  const ids = useMemo(() => new Set(chosen.map((p) => p.id)), [chosen])
  if (!chat || !chat.capabilities.invite) {
    return (
      <Modal
        label="Add people"
        title="Add people"
        width={400}
        onClose={closeDialog}
        onSubmit={closeDialog}
        foot={
          <button type="submit" className="btn primary">
            Close
          </button>
        }
      >
        <Empty>This chat does not let you add people.</Empty>
      </Modal>
    )
  }

  const toggle = (p: Person): void =>
    setChosen((list) =>
      list.some((x) => x.id === p.id) ? list.filter((x) => x.id !== p.id) : [...list, p],
    )

  const add = (): void => {
    if (chosen.length === 0) return
    void run(async () => {
      const left = [...chosen]
      try {
        while (left[0]) {
          const updated = await getClient().addMember(chatId, left[0].id)
          useStore.setState((s) => ({ chats: { ...s.chats, [updated.id]: updated } }))
          left.shift()
        }
      } catch (e) {
        setChosen(left)
        const done = chosen.length - left.length
        throw new Error(
          `${done > 0 ? `Added ${done} of ${chosen.length}. ` : ''}${errorMessage(e, 'Could not add everyone.')}`,
          { cause: e },
        )
      }
      closeDialog()
      useStore
        .getState()
        .showToast(
          chosen.length === 1 ? `Added ${chosen[0]?.name}` : `Added ${chosen.length} people`,
          { tone: 'done' },
        )
    })
  }

  return (
    <Modal
      label={`Add people to ${chat.title}`}
      title={`Add people to ${clip(chat.title, 40)}`}
      width={460}
      fill
      onClose={closeDialog}
      onSubmit={add}
      busy={busy}
      error={error}
      foot={
        <Buttons
          onClose={closeDialog}
          label={chosen.length > 1 ? `Add ${chosen.length} people` : 'Add'}
          busy={busy}
          busyLabel="Adding…"
          disabled={chosen.length === 0}
        />
      }
    >
      <PersonPicker
        accountId={chat.account_id}
        people={people}
        mode="multi"
        selected={ids}
        exclude={members}
        disabled={busy}
        placeholder="Search by name, number or username…"
        onPick={toggle}
      />
    </Modal>
  )
}

// ---- rename --------------------------------------------------------------------------------

function RenameCard({
  title,
  text,
  initial,
  placeholder,
  save,
  extra,
  actionLabel = 'Save',
}: {
  title: string
  text: string
  initial: string
  placeholder: string
  save: (name: string) => Promise<void>
  extra?: React.ReactNode
  actionLabel?: string
}) {
  const [value, setValue] = useState(initial)
  const [before, setBefore] = useState(initial)
  // The name changed, here or elsewhere: what is in the field was about the old one.
  if (initial !== before) {
    setBefore(initial)
    setValue(initial)
  }
  const { busy, error, run } = useAction()
  const go = (): void => {
    if (!value.trim() || value.trim() === initial) return
    void run(() => save(value.trim()), 'Could not save the name. Try again.')
  }
  return (
    <section className="dlg-card">
      <h3>{title}</h3>
      <p>{text}</p>
      <div className="dlg-row">
        <input
          className="input"
          aria-label={title}
          value={value}
          maxLength={100}
          placeholder={placeholder}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isComposing(e.nativeEvent)) {
              e.preventDefault()
              go()
            }
          }}
        />
        <button
          type="button"
          className="btn primary"
          disabled={busy || !value.trim() || value.trim() === initial}
          onClick={go}
        >
          {busy ? 'Saving…' : actionLabel}
        </button>
      </div>
      {extra}
      {error && (
        <p className="dlg-error inline" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}

export function RenameDialog({ chatKey }: { chatKey: string }) {
  const conversation = useConversationByKey(chatKey)
  const chat = conversation?.chats[0]
  if (!conversation || !chat) {
    return (
      <Modal
        label="Rename"
        title="Rename"
        width={400}
        onClose={closeDialog}
        onSubmit={closeDialog}
        foot={
          <button type="submit" className="btn primary">
            Close
          </button>
        }
      >
        <Empty>This chat is no longer here.</Empty>
      </Modal>
    )
  }

  return (
    <Modal
      label="Rename"
      title={chat.kind !== 'dm' ? 'Rename this group' : `Rename ${clip(conversation.title, 40)}`}
      width={460}
      onClose={closeDialog}
      onSubmit={closeDialog}
      foot={
        <button type="submit" className="btn">
          Done
        </button>
      }
    >
      <ChatNames
        conversation={conversation}
        chatKey={chatKey}
        onSaved={(text) => {
          closeDialog()
          useStore.getState().showToast(text, { tone: 'done' })
        }}
      />
    </Modal>
  )
}

/** Your own name for a chat, and for a group the one that everybody sees. */
export function ChatNames({
  conversation,
  chatKey,
  onSaved: done,
}: {
  conversation: Conversation
  chatKey: string
  onSaved: (text: string) => void
}) {
  const networks = useStore((s) => s.networks)
  const chat = conversation.chats[0]
  if (!chat) return null
  const network = networkInfo(networks, chat.network).name
  const asContact = conversation.contactId && chatKey.startsWith('c:')
  const isGroup = chat.kind !== 'dm'

  const saveLocal = async (name: string): Promise<void> => {
    if (asContact && conversation.contactId) {
      const contact = await getClient().renameContact(conversation.contactId, name)
      useStore.setState((s) => ({ contacts: { ...s.contacts, [contact.id]: contact } }))
    } else {
      const updated = await getClient().patchChat(chat.id, { custom_title: name })
      useStore.setState((s) => ({ chats: { ...s.chats, [updated.id]: updated } }))
    }
    done('Name changed')
  }

  const resetLocal = async (): Promise<void> => {
    const updated = await getClient().patchChat(chat.id, { custom_title: '' })
    useStore.setState((s) => ({ chats: { ...s.chats, [updated.id]: updated } }))
    done('Back to the original name')
  }

  const saveGroup = async (name: string): Promise<void> => {
    const updated = await getClient().renameGroup(chat.id, name)
    useStore.setState((s) => ({ chats: { ...s.chats, [updated.id]: updated } }))
    done(`Group renamed on ${network}`)
  }

  return (
    <>
      <RenameCard
        title="Your name for it"
        text={
          asContact
            ? 'Only you see this name. It follows this person across all their chats in Atrium.'
            : 'Only you see this name, in Atrium. Nobody else is told.'
        }
        initial={chat.custom_title ?? conversation.title}
        placeholder="A name that helps you"
        save={saveLocal}
        extra={
          chat.custom_title && !asContact ? (
            <button
              type="button"
              className="link-btn dlg-link"
              onClick={() =>
                void resetLocal().catch((e: unknown) =>
                  useStore
                    .getState()
                    .showToast(errorMessage(e, 'Could not save the name. Try again.'), {
                      tone: 'error',
                    }),
                )
              }
            >
              Use the original name again
            </button>
          ) : null
        }
      />
      {isGroup && chat.capabilities.rename && (
        <RenameCard
          title={`Group name on ${network}`}
          text={`Everyone in the group sees this name, on ${network} too.`}
          initial={chat.custom_title ? '' : chat.title}
          placeholder="The name for everyone"
          actionLabel="Rename for everyone"
          save={saveGroup}
        />
      )}
      {isGroup && !chat.capabilities.rename && (
        <p className="dlg-note">{network} does not let you change the group name from Atrium.</p>
      )}
    </>
  )
}

// ---- forward -------------------------------------------------------------------------------

export const SEND_LIMIT = 10

export function ForwardDialog({ message, more = [] }: { message: Message; more?: Message[] }) {
  const list = [message, ...more]
  return (
    <SendToChats
      label="Forward message"
      title={more.length > 0 ? `Forward ${list.length} messages` : 'Forward message'}
      sends={list.map((m) => (chatId) => getClient().forward(m.id, chatId, newTxnId()))}
    >
      <b>{message.sender.is_me ? 'You' : message.sender.name}</b>
      <span>
        {clip(message.text, 160) ||
          (message.attachments.length > 0
            ? message.attachments.length === 1
              ? '1 attachment'
              : `${message.attachments.length} attachments`
            : 'No text')}
      </span>
    </SendToChats>
  )
}

export function ShareContactDialog({ contact }: { contact: ContactCard }) {
  return (
    <SendToChats
      label="Forward contact"
      title="Forward contact"
      sends={[(chatId) => getClient().sendContacts(chatId, [contact], newTxnId())]}
    >
      <b>
        <bdi>{contact.name}</bdi>
      </b>
      {contact.phones?.map((p) => (
        <span key={p.number}>
          <bdi>{p.number}</bdi>
        </span>
      ))}
    </SendToChats>
  )
}

/** Picks chats and sends the same to each of them. The children say what it is. */
function SendToChats({
  label,
  title,
  sends,
  children,
}: {
  label: string
  title: string
  /** What goes to each chat, in this order. */
  sends: ((chatId: string) => Promise<unknown>)[]
  children: ReactNode
}) {
  /** How many each chat has, so trying again does not send them twice. */
  const sent = useRef(new Map<string, number>())
  const [picked, setPicked] = useState<Map<string, Chat>>(new Map())
  const { busy, error, setError, run } = useAction()
  const ids = useMemo(() => new Set(picked.keys()), [picked])

  const toggle = (chat: Chat): void =>
    setPicked((m) => {
      const next = new Map(m)
      if (next.has(chat.id)) next.delete(chat.id)
      else if (next.size < SEND_LIMIT) next.set(chat.id, chat)
      return next
    })

  const go = (targets: Chat[]): void => {
    if (targets.length === 0) return
    void run(async () => {
      const results = await Promise.allSettled(
        targets.map(async (c) => {
          // One after the other, so they arrive in this order.
          for (let i = sent.current.get(c.id) ?? 0; i < sends.length; i += 1) {
            await sends[i]!(c.id)
            sent.current.set(c.id, i + 1)
          }
        }),
      )
      const failed = targets.filter((_, i) => results[i]?.status === 'rejected')
      if (failed.length === 0) {
        closeDialog()
        useStore
          .getState()
          .showToast(
            targets.length === 1
              ? `Forwarded to ${targets[0]!.title}`
              : `Forwarded to ${targets.length} chats`,
            { tone: 'done' },
          )
        return
      }
      setPicked(new Map(failed.map((c) => [c.id, c])))
      const reason = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
      setError(
        `Could not forward to ${joinNames(failed.map((c) => c.title))}. ${errorMessage(reason.reason, '')}`.trim(),
      )
    })
  }

  return (
    <Modal
      label={label}
      title={title}
      width={480}
      fill
      onClose={closeDialog}
      onSubmit={() => go([...picked.values()])}
      busy={busy}
      error={error}
      foot={
        <Buttons
          onClose={closeDialog}
          label={picked.size > 1 ? `Forward to ${picked.size} chats` : 'Forward'}
          busy={busy}
          busyLabel="Forwarding…"
          disabled={picked.size === 0}
          extra={picked.size >= SEND_LIMIT ? `Up to ${SEND_LIMIT} chats at once` : undefined}
        />
      }
    >
      <blockquote className="dlg-quote tight">{children}</blockquote>
      <ChatPicker
        selected={ids}
        onToggle={toggle}
        onSend={(chat) => go([chat])}
        limit={SEND_LIMIT}
        disabled={busy}
        fits={writable}
      />
    </Modal>
  )
}

const writable = (chat: Chat): boolean => !chat.read_only

// ---- broadcast -----------------------------------------------------------------------------

const GAP_MS = 800
const COOLDOWN_MS = 30_000
let lastBroadcast = 0

type Step = 'write' | 'review' | 'sending' | 'done'

export function BroadcastDialog() {
  const [text, setText] = useState('')
  const [picked, setPicked] = useState<Map<string, Chat>>(new Map())
  const [step, setStep] = useState<Step>('write')
  const [progress, setProgress] = useState({
    sent: 0,
    failed: [] as { chat: Chat; error: string }[],
  })
  const [wait, setWait] = useState(0)
  const stop = useRef(false)
  const ids = useMemo(() => new Set(picked.keys()), [picked])
  const targets = [...picked.values()]

  useEffect(() => {
    if (step !== 'write' && step !== 'review') return
    const tick = (): void =>
      setWait(Math.max(0, Math.ceil((lastBroadcast + COOLDOWN_MS - Date.now()) / 1000)))
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [step])

  const tooLong = targets.find(
    (c) => c.capabilities.max_text_length && text.length > c.capabilities.max_text_length,
  )
  const ready = text.trim() !== '' && targets.length > 0 && !tooLong

  const toggle = (chat: Chat): void =>
    setPicked((m) => {
      const next = new Map(m)
      if (next.has(chat.id)) next.delete(chat.id)
      else if (next.size < SEND_LIMIT) next.set(chat.id, chat)
      return next
    })

  const send = async (): Promise<void> => {
    stop.current = false
    lastBroadcast = Date.now()
    setStep('sending')
    setProgress({ sent: 0, failed: [] })
    const body = text.trim()
    for (const [i, chat] of targets.entries()) {
      if (stop.current) break
      try {
        await getClient().sendMessage(chat.id, { client_txn_id: newTxnId(), text: body })
        setProgress((p) => ({ ...p, sent: p.sent + 1 }))
      } catch (e) {
        setProgress((p) => ({
          ...p,
          failed: [...p.failed, { chat, error: errorMessage(e, 'Could not send.') }],
        }))
      }
      if (i < targets.length - 1) await new Promise((r) => setTimeout(r, GAP_MS))
    }
    lastBroadcast = Date.now()
    setStep('done')
  }

  const done = progress.sent + progress.failed.length

  if (step === 'sending') {
    return (
      <Modal
        label="Sending"
        title="Sending…"
        sub={`${done} of ${targets.length}. Each chat gets its own message.`}
        width={440}
        onClose={() => undefined}
        foot={
          <button
            type="button"
            className="btn"
            onClick={() => {
              stop.current = true
            }}
          >
            Stop
          </button>
        }
      >
        <progress className="dlg-progress" max={targets.length} value={done} />
      </Modal>
    )
  }

  if (step === 'done') {
    const failed = progress.failed
    return (
      <Modal
        label="Broadcast finished"
        title={
          failed.length === 0 ? 'Sent' : progress.sent === 0 ? 'Not sent' : 'Sent, with problems'
        }
        sub={`${progress.sent} of ${targets.length} chats got your message.`}
        width={440}
        onClose={closeDialog}
        onSubmit={closeDialog}
        foot={
          <>
            {failed.length > 0 && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setPicked(new Map(failed.map((f) => [f.chat.id, f.chat])))
                  setStep('review')
                }}
              >
                Review failed
              </button>
            )}
            <button type="submit" className="btn primary">
              Done
            </button>
          </>
        }
      >
        {failed.length > 0 && (
          <ul className="dlg-list">
            {failed.map((f) => (
              <li key={f.chat.id} className="dlg-item">
                <span className="dlg-item-main">
                  <b className="truncate">{f.chat.title}</b>
                  <span className="dlg-meta">{f.error}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Modal>
    )
  }

  if (step === 'review') {
    return (
      <Modal
        label="Review broadcast"
        title="Ready to send?"
        sub={`${targets.length} separate ${targets.length === 1 ? 'message' : 'messages'}. Nobody sees who else got it.`}
        width={460}
        onClose={closeDialog}
        onSubmit={() => wait === 0 && void send()}
        foot={
          <>
            <button type="button" className="btn" onClick={() => setStep('write')}>
              Back
            </button>
            <button type="submit" className="btn primary" disabled={wait > 0}>
              {wait > 0 ? `Wait ${wait} s` : `Send to ${targets.length}`}
              <Tick />
            </button>
          </>
        }
      >
        <blockquote className="dlg-quote">
          <b>Your message</b>
          <span className="dlg-pre">{text.trim()}</span>
        </blockquote>
        <ul className="dlg-recipients">
          {targets.map((c) => (
            <li key={c.id}>
              <Avatar
                name={c.title}
                seed={c.contact_id ?? c.id}
                url={c.avatar_url}
                size={24}
                networks={[c.network]}
              />
              <span className="truncate">{c.title}</span>
            </li>
          ))}
        </ul>
        {wait > 0 && (
          <p className="dlg-note">
            Atrium pauses a little between broadcasts so it cannot be used to send spam.
          </p>
        )}
      </Modal>
    )
  }

  return (
    <Modal
      label="Send to several chats"
      title="Send to several chats"
      sub={`One text, sent to each chat as its own message. Up to ${SEND_LIMIT} chats at a time.`}
      width={480}
      fill
      onClose={closeDialog}
      onSubmit={() => ready && setStep('review')}
      foot={
        <Buttons
          onClose={closeDialog}
          label="Review"
          disabled={!ready}
          extra={
            tooLong
              ? `Too long for ${tooLong.title} (${tooLong.capabilities.max_text_length} characters at most)`
              : targets.length > 0
                ? `${targets.length} of ${SEND_LIMIT} chats`
                : undefined
          }
        />
      }
    >
      <div className="dlg-pad">
        <textarea
          className="input dlg-textarea"
          data-autofocus
          aria-label="Message"
          rows={3}
          value={text}
          placeholder="Write your message…"
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <ChatPicker selected={ids} onToggle={toggle} limit={SEND_LIMIT} />
    </Modal>
  )
}
