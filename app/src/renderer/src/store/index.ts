import { create } from 'zustand'
import { loadDrafts, loadPrefs } from '@/lib/prefs'
import { createAgentActions } from './agents'
import { createConnectionActions } from './connection'
import { createConversationActions } from './conversations'
import { createLoginActions } from './login'
import { createMailActions, initialMail } from './mail'
import { createPeopleActions } from './people'
import { createSendingActions } from './sending'
import { createStatusActions, loadStatusSeen } from './status'
import { createUiActions } from './ui'
import { emptyData } from './reducers'
import type { AppState } from './types'

export const useStore = create<AppState>()((set, get) => {
  const prefs = loadPrefs()
  return {
    ...emptyData,
    coreStatus: 'connecting',
    coreMessage: '',
    coreAttempt: 0,
    streamOpen: false,
    loaded: false,
    copied: null,
    loadError: null,
    epoch: 0,
    health: null,
    sample: false,
    view: 'inbox',
    signInTo: null,
    settingsSection: 'accounts',
    settingsPage: false,
    tab: 'all',
    networkFilter: null,
    accountFilter: null,
    labelFilter: null,
    activeKey: null,
    openedUnread: 0,
    highlightId: null,
    unreadHeld: null,
    jumps: 0,
    cursorKey: null,
    selected: [],
    dropped: null,
    panelOpen: prefs.panelOpen,
    inboxHidden: false,
    paletteOpen: false,
    sheet: null,
    dialog: null,
    side: null,
    back: [],
    ahead: [],
    soloKey: new URLSearchParams(location.search).get('chat'),
    drafts: loadDrafts(),
    statusSeen: loadStatusSeen(),
    statusBusy: false,
    history: null,
    rulesVersion: 0,
    typedVersions: {},
    askIn: null,
    held: {},
    lightbox: null,
    toast: null,
    replyTo: null,
    selection: null,
    editing: null,
    timelines: {},
    historyEnd: {},
    login: { step: null, network: null, busy: false, error: null },
    agentRequests: [],
    agentLogin: null,
    mail: initialMail(),
    prefs,
    ...createConnectionActions(set, get),
    ...createUiActions(set, get),
    ...createConversationActions(set, get),
    ...createSendingActions(set, get),
    ...createPeopleActions(set, get),
    ...createLoginActions(set, get),
    ...createStatusActions(set, get),
    ...createAgentActions(set, get),
    ...createMailActions(set, get),
  }
})

export type { AppState } from './types'
