import { getClient } from '@/api/session'
import { indexById } from './reducers'
import type { Get, Set } from './slice'
import type { Actions } from './types'

type PeopleActions = Pick<
  Actions,
  'mergeContacts' | 'unmerge' | 'dismissSuggestion' | 'reconnectAccount' | 'removeAccount'
>

export function createPeopleActions(set: Set, get: Get): PeopleActions {
  /** Merging changes contacts, suggestions and which contact each chat belongs to. */
  async function refreshPeople(): Promise<void> {
    const client = getClient()
    const [contacts, suggestions] = await Promise.all([client.contacts(), client.suggestions()])
    set({ contacts: indexById(contacts), suggestions })
    await get().loadAll()
  }

  /** A draft and the choices for one conversation go along when it becomes part of another. */
  function carryOver(from: string, to: string): void {
    const { drafts, prefs, setDraft, setChatPref } = get()
    const draft = drafts[from]
    if (draft && !drafts[to]) {
      setDraft(to, draft.text)
      setDraft(from, '')
    }
    if (prefs.chats[from]) setChatPref(to, { ...prefs.chats[from], ...prefs.chats[to] })
  }

  return {
    async mergeContacts(contactIds) {
      const contact = await getClient().mergeContacts(contactIds)
      const key = `c:${contact.id}`
      const gone = contactIds.filter((id) => id !== contact.id)
      const goneKeys = gone.map((id) => `c:${id}`)
      for (const from of goneKeys) carryOver(from, key)
      const follow = (k: string): string => (goneKeys.includes(k) ? key : k)
      const moves = goneKeys.includes(get().activeKey ?? '')
      // The chats and what points at them in one go, or the open conversation would close.
      set((s) => ({
        contacts: { ...s.contacts, [contact.id]: contact },
        chats: Object.fromEntries(
          Object.entries(s.chats).map(([id, c]) => [
            id,
            c.contact_id && gone.includes(c.contact_id) ? { ...c, contact_id: contact.id } : c,
          ]),
        ),
        activeKey: s.activeKey && follow(s.activeKey),
        cursorKey: s.cursorKey && follow(s.cursorKey),
        back: s.back.map(follow),
        ahead: s.ahead.map(follow),
      }))
      if (moves) void get().loadTimeline(key)
      // It is merged; that the rest could not be read again does not make it fail.
      await refreshPeople().catch(() => undefined)
    },

    async unmerge(contactId, identity) {
      await getClient().unmergeContact(contactId, identity)
      await refreshPeople()
    },

    async dismissSuggestion(id) {
      set((s) => ({ suggestions: s.suggestions.filter((x) => x.id !== id) }))
      await getClient()
        .dismissSuggestion(id)
        .catch(() => undefined)
    },

    async reconnectAccount(id) {
      const account = await getClient().reconnectAccount(id)
      set((s) => ({ accounts: { ...s.accounts, [account.id]: account } }))
    },

    async removeAccount(id) {
      await getClient().removeAccount(id)
      set((s) => {
        const { [id]: _removed, ...accounts } = s.accounts
        const chats = Object.fromEntries(
          Object.entries(s.chats).filter(([, c]) => c.account_id !== id),
        )
        return { accounts, chats }
      })
    },
  }
}
