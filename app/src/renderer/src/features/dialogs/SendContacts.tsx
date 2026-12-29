import { useEffect, useMemo, useState } from 'react'
import { getClient } from '@/api/session'
import type { Person } from '@/api/types'
import { shareable } from '@/lib/phone'
import { withPhotos } from '@/lib/personPhoto'
import { useStore } from '@/store'
import { Buttons, Modal, closeDialog } from './kit'
import { PersonPicker } from './Pickers'

/** The core takes no more in one message. */
const MAX_CONTACTS = 50

/** Everyone the connected accounts know. An account that cannot tell is left out. */
function useKnownPeople(): { people: Person[]; loading: boolean } {
  const [state, setState] = useState<{ people: Person[]; loading: boolean }>({
    people: [],
    loading: true,
  })
  useEffect(() => {
    let live = true
    const accounts = Object.values(useStore.getState().accounts)
    void Promise.all(
      accounts
        .filter((a) => a.state === 'connected')
        .map((a) =>
          getClient()
            .accountPeople(a.id)
            .then((list) => live && setState((s) => ({ ...s, people: [...s.people, ...list] })))
            .catch(() => undefined),
        ),
    ).then(() => live && setState((s) => ({ ...s, loading: false })))
    return () => {
      live = false
    }
  }, [])
  return state
}

/** Picks people whose number is known and shares them in one chat. */
export function SendContactsDialog({ chatId }: { chatId: string }) {
  const native = useStore((s) => !!s.chats[chatId]?.capabilities.contacts)
  const contacts = useStore((s) => withPhotos(s.contacts, s.prefs.personPhotos))
  const { people, loading } = useKnownPeople()
  /** By number, which stays the same while more people come in. */
  const [picked, setPicked] = useState<Set<string>>(new Set())

  const known = useMemo(
    () =>
      new Map(shareable(Object.values(contacts), people).map((s) => [s.card.phones[0]!.number, s])),
    [contacts, people],
  )
  const rows = useMemo(
    () =>
      [...known].map(([id, s]) => ({
        id,
        name: s.name,
        avatar_url: s.avatar_url,
        handle: s.card.phones.map((p) => p.number).join(', '),
      })),
    [known],
  )
  const cards = [...picked].flatMap((id) => known.get(id)?.card ?? [])

  const toggle = ({ id }: Person): void =>
    setPicked((old) => {
      const next = new Set(old)
      if (!next.delete(id) && next.size < MAX_CONTACTS) next.add(id)
      return next
    })

  const send = (): void => {
    if (cards.length === 0) return
    void useStore.getState().sendContacts(chatId, cards)
    closeDialog()
  }

  return (
    <Modal
      label="Share contacts"
      title="Share contacts"
      sub={
        native
          ? 'Everyone whose phone number Atrium knows.'
          : 'Everyone whose phone number Atrium knows. This network has no contact cards, so the name and number go as text.'
      }
      width={460}
      fill
      onClose={closeDialog}
      onSubmit={send}
      foot={
        <Buttons
          onClose={closeDialog}
          label={cards.length > 1 ? `Send ${cards.length} contacts` : 'Send contact'}
          disabled={cards.length === 0}
          extra={picked.size >= MAX_CONTACTS ? `Up to ${MAX_CONTACTS} contacts at once` : undefined}
        />
      }
    >
      <PersonPicker
        accountId={null}
        people={{
          status: loading && rows.length === 0 ? 'loading' : 'ready',
          people: rows,
          error: null,
          reload: () => undefined,
        }}
        mode="multi"
        selected={picked}
        placeholder="Search by name or number…"
        onPick={toggle}
      />
    </Modal>
  )
}
