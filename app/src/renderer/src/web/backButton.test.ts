import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Fake = Record<string, unknown> & { activeKey: string | null; dialog: unknown }
const store = vi.hoisted(() => ({ state: {} as Fake, listeners: new Set<() => void>() }))
vi.mock('@/store', () => ({
  useStore: {
    getState: () => store.state,
    setState: (patch: object) => set(patch),
    subscribe: (fn: () => void) => {
      store.listeners.add(fn)
      return () => store.listeners.delete(fn)
    },
  },
}))

const { followBackButton } = await import('./backButton')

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
  back(): void {
    queueMicrotask(() => {
      this.at -= 1
      window.dispatchEvent(new Event('popstate'))
    })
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
    lightbox: null,
    paletteOpen: false,
    dialog: null,
    selected: [],
    panelOpen: false,
    mail: { beside: false, openId: null, composing: null },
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
      set({ mail: { beside: false, openId: null, composing: null } })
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
    await back()
    expect(store.state.activeKey).toBeNull()
    expect(history.at).toBe(1)
    await back()
    expect(history.state).toBe('before Atrium')
  })

  it('goes from a mail between the chats to the list', async () => {
    set({ mail: { beside: true, openId: 'm1', composing: null } })
    expect(history.at).toBe(2)
    await back()
    expect(store.state.mail).toMatchObject({ beside: false, openId: null })
    expect(history.at).toBe(1)
  })

  it('takes one thing away at a time', async () => {
    set({ activeKey: 'a' })
    set({ dialog: { type: 'merge', key: 'a' } })
    await back()
    expect(store.state).toMatchObject({ activeKey: 'a', dialog: null })
    await back()
    expect(store.state.activeKey).toBeNull()
    expect(history.at).toBe(1)
  })

  it('closes a menu from the bottom first, and the chat stays', async () => {
    set({ activeKey: 'a' })
    set({ sheet: () => set({ sheet: null }) })
    await back()
    expect(store.state).toMatchObject({ activeKey: 'a', sheet: null })
    await back()
    expect(store.state.activeKey).toBeNull()
  })

  it('leaves no dead step behind when the app closes the chat itself', async () => {
    set({ activeKey: 'a' })
    expect(history.at).toBe(2)
    set({ activeKey: null })
    await settle()
    expect(history.at).toBe(1)
  })

  it('keeps up when another chat opens right away', async () => {
    set({ activeKey: 'a' })
    set({ activeKey: null })
    set({ activeKey: 'b' })
    await settle()
    expect(store.state.activeKey).toBe('b')
    await back()
    expect(store.state.activeKey).toBeNull()
  })

  it('stays out of the way on a wide screen', () => {
    phone = false
    set({ activeKey: 'a' })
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
