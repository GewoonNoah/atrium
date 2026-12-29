import { useEffect, useRef, useState } from 'react'
import { getClient } from '@/api/session'
import type { Account, Invite, Person } from '@/api/types'
import { Avatar } from '@/components/Avatar'
import { useNetwork } from '@/components/NetworkBadge'
import { isComposing } from '@/lib/keys'
import { plainText } from '@/lib/richtext'
import { useStore } from '@/store'
import { Buttons, Empty, ErrorLine, Loading, Modal, clip, closeDialog, useAction } from './kit'

const MAX_TOPIC = 2048

/** Changes the description of a group, for everyone in it. */
export function TopicDialog({ chatId }: { chatId: string }) {
  const chat = useStore((s) => s.chats[chatId])
  const { name } = useNetwork(chat?.network ?? '')
  const [text, setText] = useState(chat?.topic ?? '')
  const { busy, error, run } = useAction()

  const save = (): void =>
    void run(async () => {
      const updated = await getClient().setTopic(chatId, text.trim())
      useStore.getState().adoptChats([updated])
      closeDialog()
      useStore.getState().showToast('Description changed', { tone: 'done' })
    }, 'Could not change the description. Try again.')

  return (
    <Modal
      label="Description"
      title="Description of this group"
      sub={`Everyone in the group sees it on ${name}.`}
      onClose={closeDialog}
      onSubmit={save}
      busy={busy}
      error={error}
      foot={
        <Buttons
          onClose={closeDialog}
          label="Save"
          busy={busy}
          disabled={!chat || text.trim() === (chat.topic ?? '')}
        />
      }
    >
      <textarea
        className="input"
        data-autofocus
        rows={6}
        value={text}
        maxLength={MAX_TOPIC}
        aria-label="Description"
        placeholder="What is this group about?"
        onChange={(e) => setText(e.target.value)}
      />
    </Modal>
  )
}

/** The networks whose invite links Atrium can open. */
export const JOINS = ['whatsapp', 'telegram']

/** Joins a group or channel with a link: first a look at what it is. */
export function JoinForm({ account }: { account: Account }) {
  const { name } = useNetwork(account.network)
  const [link, setLink] = useState('')
  const [invite, setInvite] = useState<Invite | null>(null)
  const { busy, error, setError, run } = useAction()
  /** What is in the field now: an answer about another link is of no use. */
  const latest = useRef('')
  const pasted = useRef(false)

  const look = (url = link.trim()): void => {
    if (!url) return
    void run(async () => {
      const found = await getClient().lookAtInvite(account.id, url)
      if (latest.current === url) setInvite(found)
    }, 'Could not open this link. Check it and try again.')
  }
  const join = (): void =>
    void run(async () => {
      await getClient().joinGroup(account.id, link.trim())
      closeDialog()
      useStore
        .getState()
        .showToast(
          invite?.approval
            ? 'You asked to join. An admin has to let you in.'
            : `You joined ${invite?.name ?? ''}. The chat appears in a moment.`,
          { tone: 'done' },
        )
    }, 'Could not join. Try again.')

  return (
    <div className="dlg-group">
      <div className="dlg-pad">
        <label className="when-field">
          <span>Invite link</span>
          <input
            className="input"
            data-autofocus
            value={link}
            maxLength={500}
            placeholder={`Paste an invite link of ${name}`}
            onPaste={() => {
              pasted.current = true
            }}
            onChange={(e) => {
              const url = e.target.value.trim()
              latest.current = url
              setLink(e.target.value)
              setInvite(null)
              setError(null)
              // A link comes in one piece, so there is nothing to wait for.
              if (pasted.current && /^https?:\/\/\S+$/i.test(url)) look(url)
              pasted.current = false
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || isComposing(e.nativeEvent)) return
              e.preventDefault()
              if (!invite) look()
            }}
          />
        </label>
        {invite && (
          <div className="invite-card">
            <b dir="auto">{invite.name || 'Unnamed chat'}</b>
            <span>
              {invite.channel ? 'Channel' : 'Group'}
              {invite.members
                ? ` · ${invite.members} ${invite.members === 1 ? 'member' : 'members'}`
                : ''}
            </span>
            {invite.topic && <p dir="auto">{plainText(clip(invite.topic, 300))}</p>}
            {invite.joined && <span>You are already in it.</span>}
            {invite.approval && !invite.joined && <span>An admin has to let you in.</span>}
          </div>
        )}
        {!invite && !error && (
          <Empty>You first see which group it is. Nobody notices that you look.</Empty>
        )}
        {error && <ErrorLine text={error} />}
      </div>
      <div className="dlg-foot inline">
        <button type="button" className="btn" onClick={closeDialog}>
          Cancel
        </button>
        {invite ? (
          <button
            type="button"
            className="btn primary"
            disabled={busy || invite.joined}
            onClick={join}
          >
            {invite.approval ? 'Ask to join' : 'Join'}
          </button>
        ) : (
          <button
            type="button"
            className="btn primary"
            disabled={busy || !link.trim()}
            onClick={() => look()}
          >
            {busy ? 'Looking…' : 'Look'}
          </button>
        )}
      </div>
    </div>
  )
}

/** The people who asked to join a group. An admin lets them in, or not. */
export function JoinRequestsDialog({ chatId }: { chatId: string }) {
  const chat = useStore((s) => s.chats[chatId])
  const { name } = useNetwork(chat?.network ?? '')
  const [people, setPeople] = useState<Person[] | null>(null)
  const { busy, error, run } = useAction()

  useEffect(() => {
    void run(async () => {
      setPeople(await getClient().joinRequests(chatId))
    }, 'Could not load the requests. Try again.')
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it opens
  }, [chatId])

  const answer = (person: Person, accept: boolean): void =>
    void run(async () => {
      const updated = await getClient().answerJoinRequest(chatId, person.id, accept)
      useStore.getState().adoptChats([updated])
      setPeople((now) => now?.filter((p) => p.id !== person.id) ?? null)
    }, 'That did not work. Try again.')

  return (
    <Modal
      label="Requests to join"
      title="Requests to join"
      sub={`These people asked on ${name} to join this group.`}
      width={440}
      onClose={closeDialog}
      onSubmit={closeDialog}
      error={error}
      foot={
        <button type="submit" className="btn primary">
          Done
        </button>
      }
    >
      {!people && !error && <Loading />}
      {people?.length === 0 && <Empty>Nobody is waiting.</Empty>}
      {people?.map((p) => (
        <div key={p.id} className="join-request">
          <Avatar name={p.name} seed={p.id} url={p.avatar_url} size={34} />
          <span>
            <bdi>{p.name}</bdi>
            {p.handle && p.handle !== p.name && <small>{p.handle}</small>}
          </span>
          <button type="button" className="btn" disabled={busy} onClick={() => answer(p, false)}>
            Decline
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={() => answer(p, true)}
          >
            Let in
          </button>
        </div>
      ))}
    </Modal>
  )
}
