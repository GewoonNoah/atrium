import { useStore } from '@/store'
import { conversationByKey, mailBeside } from '@/store/selectors'
import type { AppState } from '@/store/types'

/** A page of a phone, as far as it takes to come back to it. */
export interface Place {
  view: AppState['view']
  /** The chat. */
  key?: string
  /** The community whose groups the list shows. */
  community?: string
  /** A page of the settings; without it their list. */
  section?: AppState['settingsSection']
  /** A page of mail, such as the files. */
  page?: AppState['mail']['page']
  /** The overview of the mailboxes. */
  boxes?: boolean
  /** What is open there. Which mail does not count: the next one is no other page. */
  mail?: 'read' | 'write'
}

export function placeOf(s: AppState): Place {
  const mail = s.mail.composing ? 'write' : s.mail.openId ? 'read' : undefined
  if (s.view === 'inbox') {
    if (s.activeKey) return { view: 'inbox', key: s.activeKey }
    if (mailBeside(s)) return { view: 'inbox', mail }
    return s.communityFilter ? { view: 'inbox', community: s.communityFilter } : { view: 'inbox' }
  }
  if (s.view === 'settings')
    return { view: 'settings', section: s.settingsPage ? s.settingsSection : undefined }
  if (s.view === 'mail' && s.mail.atBoxes && !mail) return { view: 'mail', boxes: true }
  if (s.view === 'mail') return { view: 'mail', page: s.mail.page, mail }
  return { view: s.view }
}

const same = (a: Place, b: Place): boolean =>
  a.view === b.view &&
  a.key === b.key &&
  a.community === b.community &&
  a.section === b.section &&
  a.page === b.page &&
  a.boxes === b.boxes &&
  a.mail === b.mail

const HOME: Place = { view: 'inbox' }
const isHome = (place: Place): boolean => same(place, HOME)

/** The pages below this one after going from `last` to `now`. The list of chats starts anew. */
export function follow(trail: Place[], last: Place, now: Place): Place[] {
  if (same(last, now)) return trail
  if (isHome(now)) return []
  const known = trail.findIndex((p) => same(p, now))
  // The overview of the mailboxes is above every list of mail, also one that opened first.
  if (last.boxes) return [...(known >= 0 ? trail.slice(0, known) : trail), last]
  if (known >= 0) return trail.slice(0, known)
  if (now.boxes && last.view === 'mail') return trail
  // An open mail between the chats closes when a chat opens, so there is no way back to it.
  const gone = last.view === 'inbox' && !!last.mail
  return gone ? trail : [...trail, last]
}

/** Goes back to a page. Returns false when it is not there any more. */
export function returnTo(place: Place): boolean {
  const s = useStore.getState()
  if (place.key) {
    const chat = conversationByKey(s, place.key, Date.now())
    if (!chat || chat.archived) return false
    if (s.activeKey === place.key) s.setView('inbox')
    else s.openConversation(place.key, 'history')
    return true
  }
  if (place.view === 'inbox') {
    if (s.view !== 'inbox') s.setView('inbox')
    s.closeInboxMail()
    s.closeConversation()
    useStore.setState({ communityFilter: place.community ?? null })
    return true
  }
  if (place.view === 'settings') {
    useStore.setState({
      view: 'settings',
      settingsPage: !!place.section,
      ...(place.section && { settingsSection: place.section }),
    })
    return true
  }
  if (place.view === 'mail') {
    if (s.mail.composing && place.mail !== 'write') s.closeComposer()
    if (s.mail.openId && !place.mail) s.closeMessageMail()
    const [page, atBoxes] = [place.page ?? null, !!place.boxes]
    if (s.mail.page !== page || s.mail.atBoxes !== atBoxes)
      useStore.setState((x) => ({ mail: { ...x.mail, page, atBoxes } }))
  }
  s.setView(place.view)
  return true
}
