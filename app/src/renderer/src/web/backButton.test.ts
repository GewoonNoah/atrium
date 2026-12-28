import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Fake = Record<string, unknown> & { activeKey: string | null; dialog: unknown }
const store = vi.hoisted(() => ({ state: {} as Fake, listeners: new Set<() => void>() }))
vi.mock('@/store', () => ({
  useStore: {
    getState: () => store.state,
    setState: (patch: object | ((s: Fake) => object)) =>
      set(typeof patch === 'function' ? patch(store.state) : patch),
    subscribe: (fn: () => void) => {
      store.listeners.add(fn)
      return () => store.listeners.delete(fn)
    },
  },
}))

vi.mock('@/store/selectors', () => ({
  mailBeside: (s: Fake) =>
    s.view === 'inbox' && !s.activeKey && (s.mail as { beside: boolean }).beside,
  conversationByKey: (_s: Fake, key: string) =>
    key === 'gone' ? null : { key, archived: key === 'archived' },
}))

const { followBackButton } = await import('./backButton')

const NO_MAIL = { beside: false, openId: null, composing: null, page: null, atBoxes: false }

function set(patch: object): void {
  store.state = { ...store.state, ...patch }
  store.listeners.forEach((fn) => fn())
}

/** Browser history with the part that matters: going back arrives later, as popstate. */
class FakeHistory {
  entries: unknown[] = ['before Atrium', null]
  at = 1
  get state(): unknown {
    return this.entries[this.at]
  }
  pushState(state: unknown): void {
    this.entries = [...this.entries.slice(0, this.at + 1), state]
    this.at += 1
  }
  go(by: number): void {
    queueMicrotask(() => {
      this.at += by
      window.dispatchEvent(new Event('popstate'))
    })
  }
  back(): void {
    this.go(-1)
  }
}

let history: FakeHistory
let phone: boolean
let stop: () => void
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
const back = async (): Promise<void> => {
  history.back()
  await settle()
}

beforeEach(() => {
  history = new FakeHistory()
  phone = true
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), { matchMedia: () => ({ matches: phone }) }),
  )
  vi.stubGlobal('history', history)
  store.state = {
    soloKey: null,
    view: 'inbox',
    activeKey: null,
    communityFilter: null,
    lightbox: null,
    paletteOpen: false,
    dialog: null,
    selected: [],
    settingsPage: false,
    settingsSection: 'system',
    setView: (view: string) => set(view === 'inbox' ? { view } : { view, communityFilter: null }),
    openConversation: (key: string) => set({ activeKey: key, view: 'inbox' }),
    closeMessageMail: () => set({ mail: { ...(store.state.mail as object), openId: null } }),
    closeComposer: () => set({ mail: { ...(store.state.mail as object), composing: null } }),
    panelOpen: false,
    mail: NO_MAIL,
    closeOverlays: () => {
      if (store.state.sheet) {
        ;(store.state.sheet as () => void)()
        return true
      }
      if (!store.state.dialog) return false
      set({ dialog: null })
      return true
    },
    closeInboxMail: () => {
      if (!(store.state.mail as { beside: boolean }).beside) return false
      set({ mail: NO_MAIL })
      return true
    },
    closeConversation: () => {
      if (!store.state.activeKey) return false
      set({ activeKey: null })
      return true
    },
  }
  stop = followBackButton()
})

afterEach(() => {
  stop()
  store.listeners.clear()
  vi.unstubAllGlobals()
})

describe('followBackButton', () => {
  it('goes from a chat to the list, and only then out of Atrium', async () => {
    set({ activeKey: 'a' })
    await settle()
    await back()
    expect(store.state.activeKey).toBeNull()
    expect(history.at).toBe(1)
    await back()
    expect(history.state).toBe('before Atrium')
  })

  it('goes from a mail between the chats to the list', async () => {
    set({ mail: { ...NO_MAIL, beside: true, openId: 'm1' } })
    await settle()
    expect(history.at).toBe(2)
    await back()
    expect(store.state.mail).toMatchObject({ beside: false, openId: null })
    expect(history.at).toBe(1)
  })

  it('goes from a folder to the overview of the mailboxes, also when a list opened first', async () => {
    set({ view: 'mail' })
    await settle()
    set({ mail: { ...NO_MAIL, atBoxes: true } })
    await settle()
    set({ mail: NO_MAIL })
    await settle()
    set({ mail: { ...NO_MAIL, openId: 'm1' } })
    await settle()
    await back()
    expect(store.state.mail).toMatchObject({ openId: null, atBoxes: false })
    await back()
    expect(store.state).toMatchObject({ view: 'mail', mail: { atBoxes: true } })
    await back()
    expect(store.state.view).toBe('inbox')
    expect(history.at).toBe(1)
  })

  it('takes one thing away at a time', async () => {
    set({ activeKey: 'a' })
    set({ dialog: { type: 'merge', key: 'a' } })
    await settle()
    await back()
    expect(store.state).toMatchObject({ activeKey: 'a', dialog: null })
    await back()
    expect(store.state.activeKey).toBeNull()
    expect(history.at).toBe(1)
  })

  it('closes a menu from the bottom first, and the chat stays', async () => {
    set({ activeKey: 'a' })
    await settle()
    set({ sheet: () => set({ sheet: null }) })
    await back()
    expect(store.state).toMatchObject({ activeKey: 'a', sheet: null })
    await back()
    expect(store.state.activeKey).toBeNull()
  })

  it('leaves no dead step behind when the app closes the chat itself', async () => {
    set({ activeKey: 'a' })
    await settle()
    expect(history.at).toBe(2)
    set({ activeKey: null })
    await settle()
    expect(history.at).toBe(1)
  })

  it('keeps up when another chat opens right away', async () => {
    set({ activeKey: 'a' })
    await settle()
    set({ activeKey: null })
    await Promise.resolve() // the entry is on its way out
    set({ activeKey: 'b' })
    await settle()
    expect(store.state.activeKey).toBe('b')
    await back()
    expect(store.state.activeKey).toBeNull()
  })

  it('stays out of the way on a wide screen', async () => {
    phone = false
    set({ activeKey: 'a' })
    await settle()
    expect(history.at).toBe(1)
  })

  it('goes from a mail to the list it was in, and then to the chats', async () => {
    set({ view: 'mail' })
    await settle()
    set({ mail: { ...NO_MAIL, openId: 'm1' } })
    await settle()
    set({ mail: { ...NO_MAIL, openId: 'm2' } }) // the next mail is no page of its own
    await settle()
    expect(history.at).toBe(3)
    await back()
    expect(store.state).toMatchObject({ view: 'mail', mail: { openId: null } })
    await back()
    expect(store.state.view).toBe('inbox')
    expect(history.at).toBe(1)
  })

  it('goes from a chat to the page or chat that opened it', async () => {
    set({ view: 'files' })
    await settle()
    set({ view: 'inbox', activeKey: 'a' })
    await settle()
    set({ activeKey: 'b' })
    await settle()
    expect(history.at).toBe(4)
    await back()
    expect(store.state.activeKey).toBe('a')
    await back()
    expect(store.state.view).toBe('files')
    await back()
    expect(store.state).toMatchObject({ view: 'inbox', activeKey: null })
    expect(history.at).toBe(1)
  })

  it('goes from a group to its community, and then to the page that opened it', async () => {
    set({ view: 'communities' })
    await settle()
    set({ view: 'inbox', communityFilter: 'c1' })
    await settle()
    set({ activeKey: 'a' })
    await settle()
    expect(history.at).toBe(4)
    await back()
    expect(store.state).toMatchObject({ view: 'inbox', activeKey: null, communityFilter: 'c1' })
    await back()
    expect(store.state.view).toBe('communities')
    await back()
    expect(store.state.view).toBe('inbox')
    expect(history.at).toBe(1)
  })

  it('goes from a community to all chats, also after a chat outside it', async () => {
    set({ communityFilter: 'c1' })
    await settle()
    set({ activeKey: 'b', communityFilter: null })
    await settle()
    await back()
    expect(store.state).toMatchObject({ activeKey: null, communityFilter: 'c1' })
    await back()
    expect(store.state.communityFilter).toBeNull()
    expect(history.at).toBe(1)
  })

  it('goes from a page of the settings to their list', async () => {
    set({ view: 'settings' })
    await settle()
    set({ settingsPage: true })
    await settle()
    await back()
    expect(store.state).toMatchObject({ view: 'settings', settingsPage: false })
  })

  it('passes over a chat that is gone or archived', async () => {
    for (const activeKey of ['archived', 'gone', 'b']) {
      set({ activeKey })
      await settle()
    }
    await back()
    await settle()
    expect(store.state.activeKey).toBeNull()
    expect(history.at).toBe(1)
  })

  it('drops every entry when the app itself goes to the list', async () => {
    set({ view: 'files' })
    await settle()
    set({ view: 'inbox', activeKey: 'a' })
    await settle()
    set({ activeKey: null })
    await settle()
    expect(history.at).toBe(1)
  })

  it('works too when the screen turns narrow with a chat open', async () => {
    phone = false
    set({ activeKey: 'a' })
    phone = true
    window.dispatchEvent(new Event('resize'))
    await back()
    expect(store.state.activeKey).toBeNull()
    expect(history.at).toBe(1)
  })
})
