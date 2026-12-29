import { isWebVersion } from '@/lib/web'
import { hapticError } from '@/lib/haptics'
import { getClient } from '@/api/session'
import { privacyOf, saveDrafts, savePrefs, withChatPref, withIncognito } from '@/lib/prefs'
import { isPhone } from '@/lib/screen'
import { toggleShown } from '@/lib/shownDeleted'
import { applyTheme, resolveTheme } from '@/lib/theme'
import { mailOfRow } from '@/lib/mixed'
import { conversationByKey, inboxKeys, visibleConversations } from './selectors'
import type { Get, Set } from './slice'
import type { Actions } from './types'

type UiActions = Pick<
  Actions,
  | 'setView'
  | 'signIn'
  | 'openSettings'
  | 'setTab'
  | 'setNetworkFilter'
  | 'setPanelOpen'
  | 'setPaletteOpen'
  | 'setLabelFilter'
  | 'openCommunity'
  | 'leaveCommunity'
  | 'loadArchived'
  | 'openDialog'
  | 'closeDialog'
  | 'setSide'
  | 'goBack'
  | 'goForward'
  | 'openNextUnread'
  | 'setChatPref'
  | 'toggleIncognito'
  | 'setPrivateByDefault'
  | 'setDraft'
  | 'setLightbox'
  | 'setReplyTo'
  | 'setSelection'
  | 'toggleDeleted'
  | 'showAllDeleted'
  | 'setEditing'
  | 'setCursor'
  | 'showToast'
  | 'dismissToast'
  | 'undoLast'
  | 'setInboxHidden'
  | 'moveCursor'
  | 'openCursor'
  | 'select'
  | 'clearSelection'
  | 'dropFiles'
  | 'closeOverlays'
  | 'setTheme'
  | 'toggleTheme'
  | 'setPref'
  | 'toggleAccountHidden'
  | 'toggleRailHidden'
>

let toastId = 0

/** How long the Undo key still works after its message has gone. */
const UNDO_MS = 60_000

const NONE: readonly string[] = []

export function createUiActions(set: Set, get: Get): UiActions {
  let last: { run: () => void; until: number } | null = null
  return {
    setView: (view) =>
      set((s) => ({
        view,
        signInTo: null,
        signInAside: false,
        communityFilter: view === 'inbox' ? s.communityFilter : null,
      })),
    signIn: (network, aside = false) => {
      // A browser cannot connect anything on a computer, and in the Cloud it would be another account.
      if (aside && isWebVersion)
        get().showToast('Sign in to this account in the Atrium app on your computer.')
      else set({ view: 'add-account', signInTo: network, signInAside: aside })
    },
    openSettings: (section, target) =>
      set((s) => ({
        view: 'settings',
        settingsSection: section ?? s.settingsSection,
        settingsPage: !!section,
        settingsTarget: target ?? null,
      })),
    setTab(tab) {
      set({ tab, communityFilter: null, view: 'inbox', selected: NONE })
      if (tab === 'archived') void get().loadArchived()
    },
    loadArchived: () =>
      getClient()
        .chats({ filter: 'archived', limit: 200 })
        .then((page) => get().adoptChats(page.chats))
        .catch(() => get().showToast('Could not load archived chats', { tone: 'error' })),
    setNetworkFilter: (networkFilter, account) =>
      set({
        networkFilter,
        accountFilter: networkFilter ? (account ?? null) : null,
        communityFilter: null,
        view: 'inbox',
        selected: NONE,
      }),
    setLabelFilter: (labelFilter) =>
      set({ labelFilter, communityFilter: null, view: 'inbox', selected: NONE }),
    openCommunity(id) {
      // On a phone a chat lies over the list.
      if (isPhone()) get().closeConversation()
      set((s) => ({
        communityFilter: id,
        communityFrom: s.view === 'communities' ? s.view : 'inbox',
        tab: 'all',
        networkFilter: null,
        accountFilter: null,
        labelFilter: null,
        view: 'inbox',
        inboxHidden: false,
        cursorKey: null,
        selected: NONE,
      }))
      // Its archived groups belong to it too.
      void get().loadArchived()
    },
    leaveCommunity() {
      if (!get().communityFilter) return false
      set((s) => ({ communityFilter: null, view: s.communityFrom, selected: NONE }))
      return true
    },
    setPanelOpen: (panelOpen) => {
      set({ panelOpen, side: null })
      get().setPref('panelOpen', panelOpen)
    },
    setPaletteOpen: (paletteOpen, paletteChips = []) => set({ paletteOpen, paletteChips }),
    openDialog: (dialog) => set({ dialog, paletteOpen: false }),
    closeDialog: () => set({ dialog: null }),
    setSide: (side) => set({ side }),
    setLightbox: (lightbox) => set({ lightbox }),
    setSelection: (selection) => set({ selection }),
    toggleDeleted: (id) => set((s) => ({ shownDeleted: toggleShown(s.shownDeleted, id) })),
    showAllDeleted: (all) => set({ shownDeleted: { all, except: [] } }),
    setReplyTo: (replyTo) => set({ replyTo, editing: null }),
    setEditing: (editing) => set({ editing, replyTo: null }),
    setCursor: (cursorKey) => set({ cursorKey }),
    showToast(text, options) {
      const undo = options?.undo
      const run =
        undo &&
        (() => {
          last = null
          undo()
        })
      if (run) last = { run, until: Date.now() + UNDO_MS }
      if (options?.tone === 'error') hapticError()
      set({
        toast: { ...options, undo: run, id: ++toastId, text, tone: options?.tone ?? 'info' },
      })
    },
    dismissToast: () => set({ toast: null }),
    undoLast() {
      // A message that has not gone out yet is more urgent than anything else.
      if (get().undoSend()) return
      if (!last || last.until < Date.now()) {
        last = null
        get().showToast('Nothing to undo')
        return
      }
      set({ toast: null })
      last.run()
    },
    setInboxHidden: (inboxHidden) => set({ inboxHidden }),

    moveCursor(delta) {
      const state = get()
      const list = inboxKeys(state, Date.now())
      if (list.length === 0) return
      // Without a marked or open chat, go on from the one that was closed last.
      const from = state.cursorKey ?? state.activeKey ?? state.back.at(-1)
      const current = list.indexOf(from ?? '')
      const next = current < 0 ? 0 : Math.min(list.length - 1, Math.max(0, current + delta))
      set({ cursorKey: list[next] ?? null })
      if (next > list.length - 10) void state.loadMoreInboxMail()
    },

    openCursor() {
      const key = get().cursorKey
      const mail = mailOfRow(key)
      if (mail) get().openInboxMail(mail)
      else if (key) get().openConversation(key)
    },

    select(key, range) {
      const s = get()
      const from = s.cursorKey ?? s.activeKey
      if (range && from) {
        const keys = visibleConversations(s, Date.now()).map((c) => c.key)
        const [a, b] = [keys.indexOf(from), keys.indexOf(key)]
        if (a >= 0 && b >= 0) {
          // The cursor stays where the range began, so another Shift click changes its end.
          set({ cursorKey: from, selected: keys.slice(Math.min(a, b), Math.max(a, b) + 1) })
          return
        }
      }
      set({
        cursorKey: key,
        selected: s.selected.includes(key)
          ? s.selected.filter((k) => k !== key)
          : [...s.selected, key],
      })
    },

    clearSelection: () => set({ selected: NONE }),

    dropFiles(key, files, chatId) {
      if (files.length === 0 && !chatId) return
      get().openConversation(key)
      set({ dropped: { key, files, chatId } })
    },

    goBack() {
      const { back, ahead, activeKey } = get()
      const key = back.at(-1)
      if (!key) return
      set({ back: back.slice(0, -1), ahead: activeKey ? [activeKey, ...ahead] : ahead })
      get().openConversation(key, 'history')
    },

    goForward() {
      const { back, ahead, activeKey } = get()
      const key = ahead[0]
      if (!key) return
      set({ ahead: ahead.slice(1), back: activeKey ? [...back, activeKey] : back })
      get().openConversation(key, 'history')
    },

    openNextUnread() {
      const list = visibleConversations(get(), Date.now())
      const at = list.findIndex((c) => c.key === get().activeKey)
      const next = [...list.slice(at + 1), ...list.slice(0, Math.max(0, at))].find(
        (c) => c.unread > 0 && !c.muted,
      )
      if (next) get().openConversation(next.key)
      else get().showToast('Nothing unread. You are up to date.')
    },

    /** Closes the topmost overlay. Returns false when nothing was open. */
    closeOverlays() {
      const s = get()
      if (s.sheet) s.sheet()
      else if (s.lightbox) set({ lightbox: null })
      else if (s.paletteOpen) set({ paletteOpen: false })
      else if (s.dialog) set({ dialog: null })
      else if (s.view === 'inbox' && s.selected.length > 0) set({ selected: NONE })
      else if (s.replyTo || s.editing) set({ replyTo: null, editing: null })
      else if (s.side) set({ side: null })
      else if (s.view === 'settings' && s.settingsPage && isPhone()) set({ settingsPage: false })
      else if (s.view !== 'inbox') set({ view: 'inbox' })
      else return false
      return true
    },

    setTheme(mode) {
      applyTheme(mode)
      window.atrium?.setTheme(mode)
      get().setPref('theme', mode)
    },

    toggleTheme() {
      const next = resolveTheme(get().prefs.theme) === 'dark' ? 'light' : 'dark'
      get().setTheme(next)
    },

    setPref(key, value) {
      const prefs = { ...get().prefs, [key]: value }
      set({ prefs })
      savePrefs(prefs)
    },

    toggleAccountHidden(accountId) {
      const now = get().prefs.hiddenAccounts
      get().setPref(
        'hiddenAccounts',
        now.includes(accountId) ? now.filter((id) => id !== accountId) : [...now, accountId],
      )
    },

    toggleRailHidden(accountId) {
      const now = get().prefs.railHidden
      get().setPref(
        'railHidden',
        now.includes(accountId) ? now.filter((id) => id !== accountId) : [...now, accountId],
      )
    },

    setChatPref(key, patch) {
      get().setPref('chats', withChatPref(get().prefs, key, patch))
    },

    toggleIncognito(key) {
      const target = key ?? get().activeKey
      const conversation = target ? conversationByKey(get(), target, Date.now()) : null
      if (!target || !conversation) return
      const hidden = !privacyOf(get().prefs, target).receipts
      get().setPref('chats', withIncognito(get().prefs, target, !hidden))
      const typing = privacyOf(get().prefs, target).typing
      get().showToast(
        hidden
          ? `${conversation.title} can see when you read and type`
          : typing
            ? `Reading ${conversation.title} privately: no read receipts`
            : `Reading ${conversation.title} privately: no read receipts, no typing`,
        { tone: 'done' },
      )
    },

    setPrivateByDefault(on) {
      get().setPref('hideReceipts', on)
      get().setPref('hideTyping', on)
    },

    setDraft(key, text) {
      const drafts = { ...get().drafts }
      if (text.trim()) drafts[key] = { text, at: Date.now() }
      else if (key in drafts) delete drafts[key]
      else return
      set({ drafts })
      saveDrafts(drafts)
    },
  }
}
