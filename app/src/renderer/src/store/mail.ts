import { isWebVersion } from '@/lib/web'
import type { MailWebJob, MailWebSettings, MailWebState, MailWebDoubt } from '@shared/ipc'
import { getClient } from '@/api/session'
import type {
  MailBody,
  MailFolder,
  MailFollowUp,
  MailMessage,
  MailOverview,
  MailPage,
  MailQuery,
  MailRole,
  MailSenderLogo,
  MailSenderPhoto,
  MailSignature,
  MailUnsearched,
  Mailbox,
  MailboxPatch,
  PlannedMail,
} from '@/api/mail'
import type { StreamEvent } from '@/api/types'
import { busyPlace, showNotice } from '@/lib/front'
import { isExtra, leads } from '@/lib/page'
import { clearReadMail, mayShowMail, toldMail, type MailNotice } from '@/lib/mailNotices'
import type { Notice } from '@/lib/notices'
import { notify as notifyComputer } from '@/lib/notify'
import { wasShown } from '@/lib/shown'
import { newTxnId } from '@/lib/id'
import {
  ALL_INBOXES,
  inAtrium,
  listedMail,
  messageFolder,
  mergePage,
  pageDoesMore,
  personName,
  sameMail,
  sortBoxes,
  viewKey,
  viewQuery,
  webMailOf,
  writesHere,
  type MailFilter,
  type MailPlace,
  type MailView,
} from '@/lib/mail'
import {
  draftText,
  isUntouched,
  loadMailDrafts,
  saveMailDrafts,
  type MailDraft,
} from '@/lib/mailDrafts'
import { dropMailPage, saveMailFiles, saveMailPage } from '@/lib/mailFiles'
import { loadMailWeb, saveMailWeb } from '@/lib/mailPrefs'
import { signatureHtml } from '@/lib/mailRich'
import { addSignature, mayHaveCode } from '@/lib/mailText'
import { isQuiet } from '@/lib/prefs'
import { playSound } from '@/lib/sound'
import { formatWake } from '@/lib/time'
import { mailOfRow, mailRowKey } from '@/lib/mixed'
import { omit } from './reducers'
import { inboxKeys, mailBeside, mixedView, readsHere } from './selectors'
import type { Get, Set as SetState } from './slice'
import { mailHere } from '@/lib/home'

export interface MailList {
  ids: readonly string[]
  /** There is more on this computer. */
  more: boolean
  status: 'loading' | 'ready' | 'error'
  loadingMore: boolean
  /** The servers have nothing older. */
  complete: boolean
}

/** The places in mail that are not a list of a mailbox. */
export type MailPageId =
  'today' | 'ready' | 'snoozed' | 'outbox' | 'waiting' | 'newsletters' | 'rules' | 'files' | 'texts'

export interface MailState {
  /** The mailboxes were read at least once. Before that nothing may be concluded from an empty list. */
  loaded: boolean
  boxes: readonly Mailbox[]
  folders: Record<string, MailFolder[]>
  /** Every message in some list. Rows read their own, so a change renders one row. */
  messages: Record<string, MailMessage>
  lists: Record<string, MailList>
  bodies: Record<string, MailBody>
  /** Why a message could not be opened. */
  problems: Record<string, string>
  view: MailView
  /** The page in the place of the list, or null for the list. */
  page: MailPageId | null
  /** On a phone: the overview of all mailboxes is on the screen, in the place of a list or page. */
  atBoxes: boolean
  /** Goes up when something changed that a page may show, so that it reads its own part again. */
  version: number
  overview: MailOverview | null
  /** Mail on a page, which no list holds. */
  held: readonly string[]
  /** Mail that is on its way out of where it was; pages leave it out until they read again. */
  leaving: readonly string[]
  /** The panel about the sender is open beside the mail. */
  about: boolean
  /** Sign-in codes in new mail; empty when the core found none. */
  codes: Record<string, string>
  /** The site of the organisation behind a mail domain, as far as it was asked. */
  sites: Record<string, string>
  /** The logo of each of those sites. */
  logos: Record<string, MailSenderLogo>
  /** Photos out of Microsoft 365, by address in small letters. */
  photos: Record<string, string>
  /** The signature of each mailbox that was needed so far. */
  signatures: Record<string, string>
  /** The same ones with their formatting and pictures. */
  signs: Record<string, string>
  /** The core only sends the text of a mail, because it is an older one. */
  textOnly: boolean
  /** The folder of a web mailbox that its page is reading now, as the key of its list. */
  reading: string | null
  refreshProblem: { key: string; message: string } | null
  folderProblems: Record<string, string>
  /** The list on screen. While someone types a search this is the one before it, so nothing flickers. */
  showing: string
  /** The search that the servers do or did. */
  server: { key: string; busy: boolean; missed?: MailUnsearched[] } | null
  openId: string | null
  /** The open mail is beside the chats in the inbox, not on the mail screen. */
  beside: boolean
  cursorId: string | null
  selected: readonly string[]
  web: Record<string, MailWebState>
  webSettings: MailWebSettings
  drafts: readonly MailDraft[]
  /** Mail that came in a moment ago, for what works on new mail. */
  arrived: readonly MailMessage[]
  /** The draft that is open in the composer. */
  composing: string | null
}

export interface MailActions {
  loadMail(): Promise<void>
  mailEvent(event: StreamEvent, late?: boolean): void
  /** Gets the logo of who is behind a mail domain, once. */
  askSenderLogo(domain: string): void
  /** Gets the photo of an address out of Microsoft 365, once. */
  askSenderPhoto(email: string): void
  /** Shows the mail screen, or one place in it. */
  openMail(place?: MailPlace): void
  openMailPage(page: MailPageId): void
  /** The overview of all mailboxes, which a phone has in the place of the side bar. */
  openMailboxes(): void
  /** Reads what needs attention again, for the start page and the counts beside the places. */
  loadMailOverview(): Promise<void>
  /** Makes messages of a page known, so that everything that works on mail works on them. */
  adoptMail(messages: readonly MailMessage[]): void
  /**
   * Opens what a notification was about: "mail:<message>", "mail:page:<page>",
   * "mail:code:<code>:<message>" or "mailbox:<id>".
   */
  openMailLink(link: string): void
  setMailFilter(filter: MailFilter): void
  setMailSearch(text: string): void
  loadMailList(): Promise<void>
  /** Gets the newest mail of these web mailboxes from their pages now. Done when it is in the list. */
  fetchWebMail(ids: string[]): Promise<void>
  loadMoreMail(): Promise<void>
  /** The mail between the chats, when that is on. */
  loadInboxMail(): Promise<void>
  /** More of it, only from this computer. */
  loadMoreInboxMail(): Promise<void>
  searchMailServers(): Promise<void>
  loadMailFolders(mailbox: string): Promise<void>
  openMessageMail(id: string): void
  /** Opens a web mailbox for sign-in or for work in the provider's own page. */
  openMailboxPage(mailbox: string): void
  backToMailList(): void
  /** Opens a mail of a web mailbox in the page of that mailbox, with an answer started or not. */
  openInPage(id: string, answer?: 'reply' | 'replyAll' | 'forward'): void
  closeMessageMail(): void
  /** Opens a mail from the inbox, beside the list. */
  openInboxMail(id: string): void
  /** Goes one step back in the mail beside the chats; false when there is none. */
  closeInboxMail(): boolean
  /**
   * Without `read` it is only loaded ahead, and does not count as opened. In a web mailbox loading
   * is opening, so there that only gives what was read before.
   */
  loadMailBody(id: string, read?: boolean): Promise<MailBody | null>
  /** Gets the pictures inside an open mail of a web mailbox from its page. */
  loadMailPictures(id: string): Promise<void>
  moveMailCursor(delta: 1 | -1): void
  selectMail(id: string, range?: boolean): void
  clearMailSelection(): void
  markMail(ids: readonly string[], change: { unread?: boolean; starred?: boolean }): Promise<void>
  moveMail(ids: readonly string[], to: { role: MailRole } | { folder: MailFolder }): Promise<void>
  /** Takes mail out of the inbox until a moment; 0 puts it back. */
  snoozeMail(ids: readonly string[], until: number): Promise<void>

  patchMailbox(id: string, patch: MailboxPatch): Promise<void>
  mailboxAdded(box: Mailbox): void
  setMailWeb(patch: Partial<MailWebSettings>): void
  mailWebState(state: MailWebState): void

  /** Opens the composer on a new draft and gives its id; null without a mailbox to send from. */
  startMail(fields: Partial<MailDraft>): string | null
  resumeMail(id: string): void
  /** Puts a draft with the others without opening it. */
  keepDraft(draft: MailDraft): void
  /** Opens a draft again that was given to the outbox a moment ago. */
  restoreDraft(draft: MailDraft): void
  /** The signature of a mailbox, from memory when it was needed before. */
  mailSignature(mailbox: string): Promise<string>
  /** Keeps what the core says about a signature, for the next mail. */
  tookSignature(mailbox: string, now: MailSignature): void
  patchDraft(id: string, patch: Partial<MailDraft>): void
  dropDraft(id: string): void
  /** Closes the composer. The draft stays, unless nothing was written in it. */
  closeComposer(): void
}

const PAGE = 50
/** The most one request gives. */
const MAX_PAGE = 200
const MAX_LISTS = 24
const MAX_BODIES = 40
const MAX_BULK = 500
const SETTLE_MS = 40
/** How long the keys rest on a mail of a web mailbox before its page opens it. */
const REST_MS = 250
/** How long mail that left stays hidden on a page, which reads itself again in the meantime. */
const LEFT_MS = 1000
/** A sign-in code is of no use after this. */
const CODE_MS = 3_600_000
/** How long questions for logos and photos wait for each other, and how many go at once. */
const LOGOS_MS = 50
const LOGOS_MOST = 100
/** After a reconnect the stream first repeats what was missed. */
const LATE_JOB = 'Atrium was reconnecting. Try again.'

export function initialMail(): MailState {
  const view: MailView = { ...ALL_INBOXES, filter: 'all', search: '' }
  return {
    loaded: false,
    boxes: [],
    folders: {},
    messages: {},
    lists: {},
    bodies: {},
    problems: {},
    view,
    page: null,
    atBoxes: false,
    version: 0,
    overview: null,
    held: [],
    leaving: [],
    about: false,
    codes: {},
    sites: {},
    logos: {},
    photos: {},
    signatures: {},
    signs: {},
    textOnly: false,
    reading: null,
    refreshProblem: null,
    folderProblems: {},
    showing: viewKey(view),
    server: null,
    openId: null,
    beside: false,
    cursorId: null,
    selected: [],
    web: {},
    webSettings: loadMailWeb(),
    drafts: loadMailDrafts(isExtra),
    arrived: [],
    composing: null,
  }
}

const NONE: readonly string[] = []

/** What the core does with mail in web mailboxes in one go; each takes seconds in the page. */
const MAX_WEB = 25
/** The list of a page comes after its count, and says more. */
const COUNT_MS = 30_000
/** How long after a change to look which notifications can go: what is read together goes together. */
const NOTICES_MS = 1500
export const IN_PAGE = 'For mail in a web mailbox that only works in its own page'

/** The parts in which the core gets a change. Web mailboxes are slow, so they go last. */
function batches(ids: readonly string[]): string[][] {
  const out: string[][] = []
  const cut = (list: string[], size: number): void => {
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  }
  cut(
    ids.filter((id) => !webMailOf(id)),
    MAX_BULK,
  )
  cut(
    ids.filter((id) => webMailOf(id)),
    MAX_WEB,
  )
  return out
}

function groupBy<T>(list: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const item of list) {
    const had = out.get(key(item))
    if (had) had.push(item)
    else out.set(key(item), [item])
  }
  return out
}

const reason = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message && !/ failed \(\d{3}\)$/.test(error.message)
    ? error.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '')
    : fallback

const DONE: Record<MailRole, [string, (n: number) => string]> = {
  archive: ['Archived', (n) => `Archived ${n} mails`],
  trash: ['Moved to the trash', (n) => `Moved ${n} mails to the trash`],
  junk: ['Moved to junk', (n) => `Moved ${n} mails to junk`],
  inbox: ['Moved to the inbox', (n) => `Moved ${n} mails to the inbox`],
  sent: ['Moved', (n) => `Moved ${n} mails`],
  drafts: ['Moved', (n) => `Moved ${n} mails`],
}

const isDoubt = (data: unknown): data is MailWebDoubt =>
  typeof data === 'object' && data !== null && 'maybeSent' in data

export function createMailActions(set: SetState, get: Get): MailActions {
  const mail = (): MailState => get().mail
  const patch = (change: Partial<MailState> | ((m: MailState) => Partial<MailState>)): void =>
    set((s) => ({
      mail: { ...s.mail, ...(typeof change === 'function' ? change(s.mail) : change) },
    }))

  /** The rows of a list ask one by one, and go together. Everything is asked once. */
  const together = (read: (list: string[]) => Promise<void>): ((one: string) => void) => {
    const asked = new Set<string>()
    const waiting: string[] = []
    const readAll = async (): Promise<void> => {
      while (waiting.length > 0) {
        const list = waiting.splice(0, LOGOS_MOST)
        // Letters are fine too; a row that comes on screen later asks again.
        await read(list).catch(() => list.forEach((one) => asked.delete(one)))
      }
    }
    return (one) => {
      if (!one || asked.has(one)) return
      asked.add(one)
      if (waiting.push(one) === 1) setTimeout(() => void readAll(), LOGOS_MS)
    }
  }
  const askLogo = together(async (domains) => {
    const { sites, logos } = await getClient().mail.logos(domains)
    patch((m) => ({
      sites: { ...m.sites, ...sites },
      logos: { ...m.logos, ...Object.fromEntries(logos.map((l) => [l.site, l])) },
    }))
  })
  const putPhotos = (photos: MailSenderPhoto[]): void => {
    if (photos.length > 0)
      patch((m) => ({
        photos: { ...m.photos, ...Object.fromEntries(photos.map((p) => [p.email, p.photo])) },
      }))
  }
  const askPhoto = together(async (emails) => putPhotos(await getClient().mail.photos(emails)))

  /** Changes that the core has not confirmed yet; a list read meanwhile must not undo them. */
  const marking = new Map<string, Partial<MailMessage>>()
  const moving = new Set<string>()
  /**
   * Mailboxes with a change that the core does not count yet. `told` is what the core said last and
   * `shown` is what is on screen; `up` says that something was marked as unread here.
   */
  const ahead = new Map<string, { told: number; shown: number; up: boolean; busy: number }>()
  /** Only the newest answer for a list counts. */
  const asked = new Map<string, number>()
  let latestRefresh = 0
  const opening = new Map<string, Promise<MailBody | null>>()
  /** Loaded ahead, and not looked at yet. */
  const peeked = new Set<string>()
  /** The date in the list of mail in web mailboxes, when it was read. */
  const readUpTo = new Map<string, number>()
  const jobs = new Set<string>()
  /** Web mailboxes whose page told a number since Atrium started. */
  const numbered = new Set<string>()
  /** Counts that are told if the mail itself does not come. */
  const counting = new Map<string, ReturnType<typeof setTimeout>>()
  let settle: ReturnType<typeof setTimeout> | undefined
  let clearing: ReturnType<typeof setTimeout> | undefined
  let preload: ReturnType<typeof setTimeout> | undefined
  let more: ReturnType<typeof setTimeout> | undefined
  let resting: ReturnType<typeof setTimeout> | undefined
  const touched = new Set<string>()

  const overlaid = (m: MailMessage): MailMessage => {
    const change = marking.get(m.id)
    return change ? { ...m, ...change } : m
  }

  /** The same object when nothing changed, so its row does not render again. */
  function adopted(known: MailState['messages'], list: readonly MailMessage[]) {
    let out = known
    for (const raw of list) {
      const m = overlaid(raw)
      const old = known[m.id]
      if (
        old &&
        old.unread === m.unread &&
        old.starred === m.starred &&
        old.answered === m.answered &&
        old.folder_id === m.folder_id &&
        old.folder === m.folder &&
        old.has_files === m.has_files &&
        old.returned_at === m.returned_at &&
        old.snoozed_until === m.snoozed_until &&
        old.snippet === m.snippet &&
        old.subject === m.subject &&
        old.date === m.date
      )
        continue
      if (out === known) out = { ...known }
      out[m.id] = m
    }
    return out
  }

  const mixedKey = (): string | null => {
    const view = mixedView(get())
    return view && viewKey(view)
  }

  /** Forgets lists that were not looked at for a while, and the messages only they had. */
  function trimmed(m: MailState): Partial<MailState> {
    const keys = Object.keys(m.lists)
    if (keys.length <= MAX_LISTS) return {}
    const current = viewKey(m.view)
    const drop = new Set(
      keys
        .filter((k) => k !== current && k !== m.showing && k !== mixedKey())
        .slice(0, keys.length - MAX_LISTS + 6),
    )
    const lists = Object.fromEntries(Object.entries(m.lists).filter(([k]) => !drop.has(k)))
    const used = new Set([...Object.values(lists).flatMap((l) => l.ids), ...m.held])
    if (m.openId) used.add(m.openId)
    const messages = Object.fromEntries(Object.entries(m.messages).filter(([id]) => used.has(id)))
    return { lists, messages }
  }

  const listOf = (m: MailState, key: string): MailList =>
    m.lists[key] ?? {
      ids: NONE,
      more: false,
      status: 'loading',
      loadingMore: false,
      complete: false,
    }

  function putPage(key: string, page: MailPage, limit: number): void {
    patch((m) => {
      const fresh = page.messages.filter((x) => !moving.has(x.id))
      const messages = adopted(m.messages, fresh)
      const old = listOf(m, key)
      const ids = mergePage(
        old.ids.filter((id) => !moving.has(id)),
        fresh,
        page.more,
        messages,
        key === m.showing || key === mixedKey() ? m.openId : null,
      )
      const same = ids.length === old.ids.length && ids.every((id, i) => id === old.ids[i])
      // Pages below the one that was read keep their own "more".
      const more = old.ids.length > limit ? old.more || page.more : page.more
      const next: MailState = {
        ...m,
        messages,
        lists: { ...m.lists, [key]: { ...old, ids: same ? old.ids : ids, more, status: 'ready' } },
        showing: key === viewKey(m.view) ? key : m.showing,
      }
      return { ...next, ...trimmed(next) }
    })
    findCodes(page.messages)
  }

  /** Looks for a sign-in code in the newest mail, so that it can be copied from the list. */
  function findCodes(list: readonly MailMessage[]): void {
    const fresh = list.filter(
      (m) => Date.now() - m.date < CODE_MS && !(m.id in mail().codes) && mayHaveCode(m),
    )
    for (const m of fresh.slice(0, 3)) void codeIn(m.id)
  }

  async function codeIn(id: string): Promise<string> {
    const known = mail().codes[id]
    if (known !== undefined) return known
    patch((m) => ({ codes: { ...m.codes, [id]: '' } }))
    const code = await getClient()
      .mail.insight(id, true)
      .then(
        (i) => i.code?.text ?? '',
        () => '',
      )
    if (code) patch((m) => ({ codes: { ...m.codes, [id]: code } }))
    return code
  }

  async function read(view: MailView): Promise<void> {
    const key = viewKey(view)
    const turn = (asked.get(key) ?? 0) + 1
    asked.set(key, turn)
    const have = mail().lists[key]
    const limit = Math.min(MAX_PAGE, Math.max(PAGE, have?.ids.length ?? 0))
    if (!have) patch((m) => ({ lists: { ...m.lists, [key]: listOf(m, key) } }))
    try {
      const page = await getClient().mail.list({ ...queryOf(view), limit })
      if (asked.get(key) === turn) putPage(key, page, limit)
    } catch {
      if (asked.get(key) !== turn) return
      patch((m) => {
        const list = listOf(m, key)
        // What is on screen is still right; only an empty list has to say that it failed.
        const status = list.ids.length > 0 ? 'ready' : 'error'
        return { lists: { ...m.lists, [key]: { ...list, status } }, showing: viewKey(m.view) }
      })
    }
  }

  async function readMixed(): Promise<void> {
    const view = mixedView(get())
    if (view) await read(view)
  }

  /** Reads what is on screen again: the list of mail, and the mail between the chats. */
  async function reread(): Promise<void> {
    const { view } = mail()
    const other = mixedKey() !== viewKey(view)
    await Promise.all([read(view), other && readMixed()])
  }

  const boxOf = (place: MailPlace): Mailbox | undefined =>
    mail().boxes.find((b) => b.id === place.mailbox)
  /** A web mailbox that shows its own page, so there is no list of it here. */
  const isWeb = (place: MailPlace): boolean => {
    const box = boxOf(place)
    return !!box && !inAtrium(box, place)
  }

  /** The folder of a web mailbox is only a path, and a search there goes through all of them. */
  const queryOf = (view: MailView): MailQuery => {
    const query = viewQuery(view)
    if (!view.mailbox || boxOf(view)?.kind !== 'web') return query
    return { ...query, mailbox: view.mailbox, folder: query.q ? undefined : query.folder }
  }

  /** The page of a web mailbox marks and moves whole conversations, so an older mail stands for its own. */
  const listed = (ids: readonly string[]): string[] => [
    ...new Set(ids.map((id) => (mail().messages[listedMail(id)] ? listedMail(id) : id))),
  ]

  /** Mail of which only the page itself can do everything: that of Gmail on the web. */
  const pageOnly = (id: string): boolean => {
    const web = webMailOf(id)
    return !!web && !pageDoesMore(mail().boxes.find((b) => b.id === web.mailbox))
  }

  /** Checks the inbox of every mailbox, and gives the names of those where that did not work. */
  async function checkInboxes(): Promise<string[]> {
    const { boxes } = mail()
    const missed = new Set<string>()
    const check = async (box: Mailbox): Promise<void> => {
      try {
        if (box.state === 'needs_password') throw new Error('It has no password')
        const web = box.kind === 'web'
        await getClient().mail.refresh({ mailbox: box.id, ...(web && { check: 1 as const }) })
      } catch {
        missed.add(box.id)
      }
    }
    // The pages of web mailboxes share one hidden window, and waiting for it counts as their time.
    const pages = async (): Promise<void> => {
      for (const box of boxes) if (box.kind === 'web') await check(box)
    }
    await Promise.all([pages(), ...boxes.filter((b) => b.kind !== 'web').map(check)])
    return boxes.filter((b) => missed.has(b.id)).map((b) => b.name)
  }

  /** Asks the servers for news. An explicit check of Outlook waits for the page, even with no unread mail. */
  async function refresh(place: MailPlace, check = false): Promise<void> {
    const own = mail().boxes.some((b) => b.kind === 'imap')
    const every = check && !place.mailbox && !place.role
    if (isWeb(place) || !(place.mailbox || place.role || own || every)) return
    const all: MailView = { ...place, filter: 'all', search: '' }
    const key = viewKey(all)
    const web = boxOf(place)?.kind === 'web'
    const askPage = web && (check || !place.folder)
    // The trash of a web mailbox is only read now, which takes seconds. Until then it is not empty.
    const slow = check || !!place.role || web
    if (slow && mail().reading === key) return
    const turn = ++latestRefresh
    patch({ reading: slow ? key : null, refreshProblem: null })
    try {
      if (every) {
        const missed = await checkInboxes()
        if (missed.length > 0 && turn === latestRefresh)
          patch({ refreshProblem: { key, message: `Could not check: ${missed.join(', ')}` } })
      } else await getClient().mail.refresh({ ...queryOf(all), ...(askPage && { check: 1 }) })
    } catch (error) {
      if ((web || check) && turn === latestRefresh)
        patch({ refreshProblem: { key, message: reason(error, 'Could not load your mail') } })
    } finally {
      if (slow && turn === latestRefresh) {
        const { view } = mail()
        if (!isWeb(view) && viewKey({ ...view, filter: 'all', search: '' }) === key)
          await read(view)
        if (turn === latestRefresh) patch({ reading: null })
      }
    }
  }

  function show(view: MailView): void {
    const key = viewKey(view)
    patch({
      view,
      page: null,
      showing: key,
      server: null,
      openId: null,
      cursorId: null,
      selected: NONE,
    })
    if (!isWeb(view)) void read(view)
  }

  /** `here` leaves the servers alone: only what this computer has. */
  async function readMore(view: MailView, here = false): Promise<void> {
    const key = viewKey(view)
    const list = mail().lists[key]
    if (!list || list.loadingMore || list.status !== 'ready') return
    if (!list.more && (here || list.complete || view.search.trim() || boxOf(view)?.kind === 'web'))
      return
    const put = (change: Partial<MailList>): void =>
      patch((m) => ({ lists: { ...m.lists, [key]: { ...listOf(m, key), ...change } } }))
    put({ loadingMore: true })
    const client = getClient().mail
    try {
      let more = list.more
      // With a filter a batch from the server can hold nothing that fits, so try a few.
      for (let tries = 0; tries < 4; tries += 1) {
        if (!more) {
          if (here) break
          const { added } = await client.older(queryOf({ ...view, filter: 'all' }))
          if (added === 0) {
            put({ complete: true })
            break
          }
        }
        const lastId = listOf(mail(), key).ids.at(-1)
        const last = lastId ? mail().messages[lastId] : undefined
        const page = await client.list({
          ...queryOf(view),
          limit: PAGE,
          before: last?.date,
          before_id: last?.id,
        })
        patch((m) => {
          const had = listOf(m, key)
          const ids = new Set(had.ids)
          const fresh = page.messages.filter((x) => !ids.has(x.id) && !moving.has(x.id))
          return {
            messages: adopted(m.messages, fresh),
            lists: {
              ...m.lists,
              [key]: { ...had, ids: [...had.ids, ...fresh.map((x) => x.id)], more: page.more },
            },
          }
        })
        if (page.messages.length > 0) break
        more = page.more
      }
    } catch (error) {
      get().showToast(reason(error, 'Could not get older mail'), { tone: 'error' })
    } finally {
      put({ loadingMore: false })
    }
  }

  /** Several changes often come together; the list on screen is read once for all of them. */
  function changed(mailbox: string): void {
    touched.add(mailbox)
    settle ??= setTimeout(() => {
      settle = undefined
      const boxes = [...touched]
      touched.clear()
      const { view, folders } = mail()
      const key = viewKey(view)
      if (!isWeb(view) && (!view.mailbox || boxes.includes(view.mailbox))) void read(view)
      if (mixedKey() !== key) void readMixed()
      for (const id of boxes) if (folders[id]) void get().loadMailFolders(id)
    }, SETTLE_MS)
    moreChanged()
  }

  /** Pages and counts read again, once for changes that come together. */
  function moreChanged(): void {
    more ??= setTimeout(() => {
      more = undefined
      patch((m) => ({ version: m.version + 1 }))
      if (get().view === 'mail' || get().view === 'today') void get().loadMailOverview()
    }, SETTLE_MS)
  }

  const mayNotify = (): boolean => {
    const { prefs } = get()
    return leads(get()) && prefs.notifications && !isQuiet(prefs, Date.now())
  }

  function notify(
    title: string,
    body: string,
    link: string,
    about?: MailNotice,
    from?: Pick<Notice, 'mail' | 'box'>,
  ): void {
    const place = busyPlace()
    if (place) {
      // The mail page shows it already.
      if (!place.open.includes('mail'))
        showNotice(place, { title, body, chatId: link, tag: link, ...from })
      return
    }
    playSound(get().prefs.sound)
    notifyComputer({ title, body, chatId: link })
    if (!about) return
    toldMail(link, about)
    clearNotices() // it can have been read just before this
  }

  /** Takes away the notifications of mail that was read, once for changes that come together. */
  function clearNotices(): void {
    if (!leads(get()) || !mayShowMail()) return
    clearing ??= setTimeout(() => {
      clearing = undefined
      // Not reached, or an older core: the next change tries again.
      clearReadMail(() => mail().boxes).catch(() => undefined)
    }, NOTICES_MS)
  }

  /** The mailbox, when there are more to tell it apart from. */
  const severalBox = (id: string | undefined): Mailbox | undefined =>
    mail().boxes.length > 1 ? mail().boxes.find((b) => b.id === id) : undefined

  function notifyNew(mailboxId: string, list: MailMessage[]): void {
    const box = mail().boxes.find((b) => b.id === mailboxId)
    const first = list.at(-1)
    if (leads(get()) && busyPlace()) wasShown(list.map((m) => m.id))
    if (!first || !mayNotify()) return
    const preview = get().prefs.notificationPreview
    const several = severalBox(mailboxId)
    const about = { ids: list.filter((m) => m.unread).map((m) => m.id) }
    if (list.length === 1) {
      const who = personName(first.from)
      const tell = (code: string): void =>
        code
          ? notify(
              `${who}: ${code}`,
              'Click to copy the code and open the mail',
              `mail:code:${code}:${first.id}`,
              about,
              { mail: first, box: several },
            )
          : notify(
              several ? `${who} · ${several.name}` : who,
              preview ? first.subject || first.snippet || 'No subject' : 'New mail',
              `mail:${first.id}`,
              about,
              { mail: first, box: several },
            )
      if (preview && mayHaveCode(first)) void codeIn(first.id).then(tell)
      else tell('')
      return
    }
    const senders = [...new Set(list.map((m) => personName(m.from)))].slice(0, 4).join(', ')
    notify(
      several ? `${list.length} new mails · ${several.name}` : `${list.length} new mails`,
      preview ? senders : 'New mail',
      `mailbox:${mailboxId}`,
      about,
      { box },
    )
  }

  /** An AI agent put a mail ready to look at. */
  function preparedMail(p: PlannedMail): void {
    const title = 'Your AI agent prepared a mail'
    if (mayNotify())
      notify(
        title,
        get().prefs.notificationPreview ? p.mail.subject || 'No subject' : 'Open Atrium to see it',
        'mail:page:outbox',
        undefined,
        { box: severalBox(p.mailbox_id) },
      )
    // The mail page gets no notification, and there it is only a number beside the outbox.
    if (leads(get()) && get().view === 'mail' && mail().page !== 'outbox')
      get().showToast(title, {
        action: { label: 'Open', run: () => get().openMailPage('outbox') },
      })
  }

  /** A prepared mail that is open here was sent or thrown away, maybe by the agent. */
  function leftOutbox(id: string): void {
    for (const d of mail().drafts) {
      if (d.planned?.id !== id || !d.planned.review) continue
      if (isUntouched(d)) get().dropDraft(d.id)
      else
        get().patchDraft(d.id, {
          planned: undefined,
          problem:
            'This mail was sent or thrown away in the meantime. What you see here is your own version, which was not sent.',
        })
    }
  }

  function plannedChanged(p: PlannedMail | { id: string; state: 'sent' | 'cancelled' }): void {
    moreChanged()
    if (!('mail' in p)) return leftOutbox(p.id)
    if (p.state === 'review' && p.rev === 1) return preparedMail(p)
    if (!mayNotify() || (p.state !== 'failed' && p.state !== 'unsure')) return
    notify(
      p.state === 'failed' ? 'A mail was not sent' : 'A mail may not have been sent',
      get().prefs.notificationPreview ? p.mail.subject || 'No subject' : 'Open Atrium to see it',
      'mail:page:outbox',
      undefined,
      { box: severalBox(p.mailbox_id) },
    )
  }

  function followUpChanged(f: { state: string } & Partial<MailFollowUp>): void {
    moreChanged()
    if (f.state !== 'due' || !mayNotify()) return
    notify(
      'Nobody answered yet',
      get().prefs.notificationPreview ? f.subject || 'No subject' : 'A mail that you sent',
      'mail:page:waiting',
      undefined,
      { box: severalBox(f.mailbox_id) },
    )
  }

  /**
   * Opens a mail that somebody did not point at: the next one after another. The page of a web
   * mailbox needs seconds for each and marks it as read, so there only the one they stay at opens.
   */
  function openNext(id: string): void {
    if (!webMailOf(id) || mail().bodies[id]) return get().openMessageMail(id)
    patch({ openId: id, cursorId: id, selected: NONE })
    clearTimeout(resting)
    resting = setTimeout(() => {
      if (mail().openId === id && !mail().composing) get().openMessageMail(id)
    }, REST_MS)
  }

  /** Takes mail off the screen at once; the servers follow. Gives the mail that opens next. */
  function takeOut(ids: ReadonlySet<string>): void {
    const start = mail()
    const wasOpen = !!start.openId && ids.has(listedMail(start.openId))
    const inInbox = get().view === 'inbox' && (start.beside || !!mixedView(get()))
    // A page does not have the neighbours of the list behind it.
    const next = start.page || inInbox ? null : neighbour(ids)
    const row = inInbox ? rowAfter(ids) : null
    for (const id of ids) moving.add(id)
    patch((m) => ({
      lists: Object.fromEntries(
        Object.entries(m.lists).map(([key, l]) =>
          l.ids.some((id) => ids.has(id))
            ? [key, { ...l, ids: l.ids.filter((id) => !ids.has(id)) }]
            : [key, l],
        ),
      ),
      leaving: [...m.leaving, ...ids],
      selected: NONE,
      cursorId: next,
      openId: wasOpen ? null : m.openId,
    }))
    if (inInbox) {
      if (!ids.has(mailOfRow(get().cursorKey) ?? '')) return
      set({ cursorKey: row })
      if (!wasOpen || !start.beside || start.composing || !row) return
      const nextMail = mailOfRow(row)
      if (!nextMail) get().openCursor()
      else if (readsHere(get(), nextMail)) openNext(nextMail)
      return
    }
    // Mail that opens in its own page leaves this list: only after a click.
    if (wasOpen && next && readsHere(get(), next) && !start.composing) openNext(next)
  }

  function outAgain(ids: ReadonlySet<string>, now = false): void {
    for (const id of ids) moving.delete(id)
    const show = (): void =>
      patch((m) => ({ leaving: m.leaving.filter((id) => !ids.has(id) || moving.has(id)) }))
    if (now) show()
    else setTimeout(show, LEFT_MS)
    moreChanged()
  }

  async function withFiles(job: MailWebJob): Promise<MailWebJob> {
    const files = job.mail?.files
    if (!job.mail || !files?.length) return job
    const { jobFile } = getClient().mail
    const whole = await Promise.all(
      files.map(async (f, n) => ({ ...f, data: await jobFile(job.id, n) })),
    )
    return { ...job, mail: { ...job.mail, files: whole } }
  }

  /** The pages of web mailboxes belong to the main window, so that does the work there. */
  async function runJob(job: MailWebJob, late: boolean): Promise<void> {
    // An event can come twice, and a mail must never go out twice.
    if (jobs.has(job.id)) return
    jobs.add(job.id)
    const run = window.atrium?.mailWebRun
    const answer = late
      ? { error: LATE_JOB }
      : !run
        ? { error: 'This version of Atrium cannot work in web mailboxes.' }
        : await withFiles(job)
            .then(async (whole) => {
              if (job.action === 'send') await getClient().mail.takeJob(job.id)
              return run(whole)
            })
            .then(
              (data) =>
                isDoubt(data) ? { error: data.error, maybe_sent: true } : { data: data ?? null },
              (e: unknown) => ({ error: reason(e, 'The page did not do what was asked.') }),
            )
    await getClient()
      .mail.finishJob(job.id, answer)
      .catch(() => undefined)
  }

  function dropBox(id: string): void {
    patch((m) => {
      const gone = (messageId: string): boolean => m.messages[messageId]?.mailbox_id === id
      const lists = Object.fromEntries(
        Object.entries(m.lists)
          .filter(([key]) => !key.startsWith(`${id}\n`))
          .map(([key, l]) => [key, { ...l, ids: l.ids.filter((x) => !gone(x)) }]),
      )
      return {
        boxes: m.boxes.filter((b) => b.id !== id),
        folders: omit(m.folders, id),
        folderProblems: omit(m.folderProblems, id),
        web: omit(m.web, id),
        lists,
        openId: m.openId && gone(m.openId) ? null : m.openId,
        messages: Object.fromEntries(
          Object.entries(m.messages).filter(([, x]) => x.mailbox_id !== id),
        ),
        bodies: Object.fromEntries(Object.entries(m.bodies).filter(([, x]) => x.mailbox_id !== id)),
      }
    })
    if (mail().view.mailbox === id) show({ ...ALL_INBOXES, filter: 'all', search: '' })
  }

  /** A mailbox as the core has it, with the count that is ahead of it while a change is on its way. */
  function counted(box: Mailbox): Mailbox {
    const a = ahead.get(box.id)
    if (!a) return box
    // Less can be the change itself, and more is new mail unless it was marked as unread here.
    if (box.unread > a.told && !a.up) a.shown += box.unread - a.told
    a.told = box.unread
    return { ...box, unread: Math.max(0, a.shown) }
  }

  const putBox = (raw: Mailbox): void => {
    const box = counted(raw)
    patch((m) => ({ boxes: sortBoxes([...m.boxes.filter((b) => b.id !== box.id), box]) }))
  }

  /** What the core said, without what is ahead of it. */
  const toldUnread = (box: Mailbox): number => ahead.get(box.id)?.told ?? box.unread

  function inInbox(m: MailMessage): boolean {
    if (m.snoozed_until) return false // that is not in the count
    if (m.web) return !m.folder
    const folder = messageFolder(m, mail().folders[m.mailbox_id])
    if (folder) return folder.role === 'inbox'
    // The folders are only read when somebody opens them. Without them the place on screen tells.
    const { view } = mail()
    return get().view === 'inbox' || (!view.folder && !view.role && !view.search.trim())
  }

  /**
   * Counts a change at once, because a server or the page of a web mailbox can take seconds. What it
   * gives is for when the change is done or failed: then the count of the core is right again.
   */
  function countAhead(changes: Iterable<readonly [box: string, by: number]>): () => Promise<void> {
    const sums = new Map<string, number>()
    for (const [id, by] of changes) sums.set(id, (sums.get(id) ?? 0) + by)
    const shown = (): void =>
      patch((m) => ({
        boxes: m.boxes.map((b) => {
          const a = sums.has(b.id) && ahead.get(b.id)
          return a ? { ...b, unread: Math.max(0, a.shown) } : b
        }),
      }))
    for (const [id, by] of sums) {
      const box = mail().boxes.find((b) => b.id === id)
      const a = ahead.get(id) ?? {
        ...{ told: box?.unread ?? 0, shown: box?.unread ?? 0 },
        ...{ up: false, busy: 0 },
      }
      a.shown += by
      a.up ||= by > 0
      a.busy += 1
      ahead.set(id, a)
    }
    if (sums.size > 0) shown()
    return async () => {
      if (sums.size === 0) return
      for (const id of sums.keys()) {
        const a = ahead.get(id)
        if (a) a.busy -= 1
      }
      // The event with the new count can come after the answer, so ask for it.
      const now = await getClient()
        .mail.mailboxes()
        .catch(() => [])
      for (const id of sums.keys()) {
        const a = ahead.get(id)
        if (!a || a.busy > 0) continue // the last change does it
        a.shown = now.find((b) => b.id === id)?.unread ?? a.told
      }
      shown()
      for (const id of sums.keys()) if (ahead.get(id)?.busy === 0) ahead.delete(id)
    }
  }

  /** The same between the chats in the inbox, where the next one can be a chat. */
  function rowAfter(ids: ReadonlySet<string>): string | null {
    const keys = inboxKeys(get(), Date.now())
    const stays = (key: string): boolean => !ids.has(mailOfRow(key) ?? '')
    const at = keys.findIndex((key) => !stays(key))
    return keys.slice(at + 1).find(stays) ?? keys.slice(0, Math.max(0, at)).findLast(stays) ?? null
  }

  /** The message below the ones that go away, or else the one above. */
  function neighbour(ids: ReadonlySet<string>): string | null {
    const m = mail()
    const list = listOf(m, m.showing).ids
    const at = list.findIndex((id) => ids.has(id))
    return (
      list.slice(at + 1).find((id) => !ids.has(id)) ??
      list.slice(0, Math.max(0, at)).findLast((id) => !ids.has(id)) ??
      null
    )
  }

  /** Puts mail back where it was. A server gives moved mail a new id, so look for it there first. */
  async function moveBack(
    messages: MailMessage[],
    to: { role: MailRole } | { folder: MailFolder },
  ): Promise<void> {
    const client = getClient().mail
    // The core knows where it moved the mail of a page, and there it keeps its id.
    const web = messages.filter((m) => m.web)
    for (const [home, list] of groupBy(web, (m) => `${m.mailbox_id}:${m.folder ?? ''}`)) {
      const folder = list[0]?.folder
      for (const part of batches(list.map((m) => m.id)))
        await client.move(part, folder ? { folder_id: folder } : { role: 'inbox' })
      changed(home.slice(0, home.indexOf(':')))
    }
    const own = messages.filter((m) => !m.web)
    for (const [boxId, list] of groupBy(own, (m) => m.mailbox_id)) {
      const folder =
        'folder' in to ? to.folder : (await client.folders(boxId)).find((f) => f.role === to.role)
      if (!folder) throw new Error('That folder is not there any more')
      await client.refresh({ folder: folder.id })
      const oldest = Math.min(...list.map((m) => m.date))
      const there: MailMessage[] = []
      for (let last: MailMessage | undefined, more = true; more && there.length < 2000;) {
        const page: MailPage = await client.list({
          folder: folder.id,
          limit: MAX_PAGE,
          before: last?.date,
          before_id: last?.id,
        })
        there.push(...page.messages)
        last = page.messages.at(-1)
        more = page.more && !!last && last.date >= oldest
      }
      const found = list.flatMap((m) => {
        const now = there.find((t) => sameMail(t, m))
        return now ? [{ id: now.id, home: m.folder_id }] : []
      })
      if (found.length < list.length) throw new Error('Some of it could not be found any more')
      for (const [home, group] of groupBy(found, (f) => f.home)) {
        await client.move(
          group.map((g) => g.id),
          { folder_id: home },
        )
      }
      changed(boxId)
    }
  }

  const signing = new Map<string, Promise<MailSignature | null>>()

  function setDrafts(drafts: readonly MailDraft[], now = false): void {
    patch({ drafts })
    saveMailDrafts(drafts, now)
  }

  return {
    async loadMail() {
      if (get().soloKey || !mailHere()) return
      let boxes: Mailbox[]
      try {
        boxes = await getClient().mail.mailboxes()
      } catch {
        return // A core without mail; the chats work as always.
      }
      patch({ boxes: sortBoxes(boxes.map(counted)), loaded: true })
      moreChanged()
      clearNotices()
      const { view, folders } = mail()
      if (view.mailbox && !boxes.some((b) => b.id === view.mailbox)) {
        show({ ...ALL_INBOXES, filter: 'all', search: '' })
      } else if (!isWeb(view) && boxes.length > 0) void read(view)
      if (mixedKey() !== viewKey(mail().view)) void readMixed()
      for (const id of Object.keys(folders)) void get().loadMailFolders(id)
    },

    mailEvent(event, late = false) {
      if (get().soloKey) return
      if (['mail.mailbox', 'mail.changed', 'mail.removed'].includes(event.type)) clearNotices()
      switch (event.type) {
        case 'mail.mailbox': {
          const box = event.data as Mailbox
          const known = mail().boxes.find((b) => b.id === box.id)
          putBox(box)
          if (known?.error !== box.error || known?.state !== box.state) moreChanged()
          break
        }
        case 'mail.removed':
          dropBox((event.data as { id: string }).id)
          break
        case 'mail.changed':
          changed((event.data as { mailbox_id: string }).mailbox_id)
          break
        case 'mail.new': {
          const data = event.data as {
            mailbox_id: string
            notify: boolean
            messages: MailMessage[] | null
          }
          clearTimeout(counting.get(data.mailbox_id))
          if (!late && data.messages?.length) patch({ arrived: data.messages })
          if (data.notify) notifyNew(data.mailbox_id, data.messages ?? [])
          break
        }
        case 'mail.outbox':
          if (late) moreChanged()
          else plannedChanged(event.data as Parameters<typeof plannedChanged>[0])
          break
        case 'mail.followup':
          if (late) moreChanged()
          else followUpChanged(event.data as Parameters<typeof followUpChanged>[0])
          break
        case 'mail.rules':
          moreChanged()
          break
        case 'mail.logo': {
          const logo = event.data as MailSenderLogo
          patch((m) => ({ logos: { ...m.logos, [logo.site]: logo } }))
          break
        }
        case 'mail.photo':
          putPhotos([event.data as MailSenderPhoto])
          break
        case 'mail.job':
          // Never in a browser: the core keeps these to the window of the app.
          if (!isWebVersion && leads(get())) void runJob(event.data as MailWebJob, late)
          break
      }
    },

    askSenderLogo: askLogo,
    askSenderPhoto: askPhoto,

    openMail(place) {
      if (get().soloKey) return // A window for one chat has no other screens.
      if (mail().beside) patch({ beside: false, openId: null })
      if (place && mail().atBoxes) patch({ atBoxes: false })
      get().setView('mail')
      void get().loadMailOverview()
      const { view, page } = mail()
      if (
        place &&
        (place.mailbox !== view.mailbox ||
          place.folder !== view.folder ||
          !!place.inPage !== !!view.inPage ||
          place.role !== view.role ||
          view.search)
      )
        show({ ...place, filter: 'all', search: '' })
      else {
        // The list that was behind a page starts without the mail that the page had open.
        if (place && page) patch({ page: null, openId: null })
        if (!isWeb(view)) void read(view)
      }
      if (place?.mailbox && !isWeb(place)) void get().loadMailFolders(place.mailbox)
      void refresh(mail().view)
    },

    openMailPage(page) {
      if (get().soloKey) return
      if (mail().composing) get().closeComposer()
      patch({
        page,
        atBoxes: false,
        openId: null,
        beside: false,
        cursorId: null,
        selected: NONE,
        leaving: NONE,
      })
      get().setView('mail')
      void get().loadMailOverview()
    },

    openMailboxes() {
      if (get().soloKey) return
      if (mail().composing) get().closeComposer()
      patch({ atBoxes: true, openId: null, beside: false, selected: NONE })
      get().setView('mail')
      void get().loadMailOverview()
    },

    async loadMailOverview() {
      const overview = await getClient()
        .mail.overview()
        .catch(() => null)
      if (!overview) return // An older core, or one that restarts. What was there stays.
      get().adoptMail([...overview.unread.messages, ...overview.snoozed.today])
      patch({ overview })
      findCodes(overview.unread.messages)
    },

    adoptMail(messages) {
      patch((m) => ({
        messages: adopted(m.messages, messages),
        held: [...m.held, ...messages.map((x) => x.id)].slice(-2 * MAX_BULK),
      }))
    },

    openMailLink(link) {
      const [kind, id = ''] = [link.slice(0, link.indexOf(':')), link.slice(link.indexOf(':') + 1)]
      if (kind === 'mailbox') return get().openMail({ mailbox: id, folder: null })
      if (id.startsWith('page:')) return get().openMailPage(id.slice(5) as MailPageId)
      const [, code, message] = /^code:([^:]+):(.+)$/.exec(id) ?? []
      if (code)
        navigator.clipboard.writeText(code).then(
          () => get().showToast('Code copied', { tone: 'done' }),
          () => undefined,
        )
      get().openMail(ALL_INBOXES)
      get().openMessageMail(message ?? id)
    },

    setMailFilter(filter) {
      const { view } = mail()
      if (filter !== view.filter) show({ ...view, filter })
    },

    setMailSearch(text) {
      const { view, showing } = mail()
      const next = { ...view, search: text }
      if (viewKey(next) === viewKey(view)) return patch({ view: next })
      const known = mail().lists[viewKey(next)] !== undefined
      patch({
        view: next,
        showing: known ? viewKey(next) : showing,
        server: null,
        cursorId: null,
        selected: NONE,
      })
      void read(next)
    },

    async loadMailList() {
      const { view } = mail()
      if (isWeb(view)) return
      if (!view.mailbox) window.atrium?.mailWebCheck?.()
      if (view.mailbox && mail().folderProblems[view.mailbox])
        void get().loadMailFolders(view.mailbox)
      await Promise.all([read(view), refresh(view, true)])
    },

    async fetchWebMail(ids) {
      const { mail: client } = getClient()
      await Promise.all(ids.map((mailbox) => client.refresh({ mailbox }).catch(() => undefined)))
      if (!isWeb(mail().view)) await read(mail().view)
    },

    loadMoreMail: () => readMore(mail().view),

    loadInboxMail: readMixed,

    async loadMoreInboxMail() {
      const view = mixedView(get())
      if (view) await readMore(view, true)
    },

    async searchMailServers() {
      const { view } = mail()
      const key = viewKey(view)
      if (!view.search.trim() || mail().server?.busy) return
      patch({ server: { key, busy: true } })
      try {
        const page = await getClient().mail.search({ ...queryOf(view), limit: MAX_PAGE })
        putPage(key, page, MAX_PAGE)
        if (mail().server?.key === key) {
          patch({ server: { key, busy: false, missed: page.not_searched } })
        }
      } catch (error) {
        if (mail().server?.key === key) patch({ server: null })
        get().showToast(reason(error, 'The mail server could not search'), { tone: 'error' })
      }
    },

    async loadMailFolders(mailbox) {
      if (mail().folderProblems[mailbox])
        patch((m) => ({ folderProblems: omit(m.folderProblems, mailbox) }))
      try {
        const folders = await getClient().mail.folders(mailbox)
        if (folders && mail().boxes.some((b) => b.id === mailbox))
          patch((m) => ({ folders: { ...m.folders, [mailbox]: folders } }))
      } catch (error) {
        if (!mail().folders[mailbox] && mail().boxes.some((b) => b.id === mailbox))
          patch((m) => ({
            folderProblems: {
              ...m.folderProblems,
              [mailbox]: reason(error, 'Could not load the folders'),
            },
          }))
      }
    },

    openMailboxPage(mailbox) {
      if (get().soloKey) return
      const box = mail().boxes.find((b) => b.id === mailbox)
      if (isWebVersion && inAtrium(box)) {
        if (box?.url) window.open(box.url, '_blank', 'noopener')
        return
      }
      if (mail().composing) get().closeComposer()
      const { view, page, beside } = mail()
      if (inAtrium(box) && view.mailbox === mailbox && !page && !beside) {
        // Keep the search, filter and folder for the way back.
        get().setView('mail')
        patch({ view: { ...view, inPage: true }, atBoxes: false, selected: NONE })
      } else {
        get().openMail({ mailbox, folder: null, inPage: inAtrium(box) })
      }
    },

    backToMailList() {
      const { view } = mail()
      if (!view.inPage || !view.mailbox) return
      patch({ view: { ...view, inPage: false } })
      void get().loadMailFolders(view.mailbox)
      void get().loadMailList()
    },

    openInPage(id, answer) {
      const web = webMailOf(id)
      if (!web) return
      if (isWebVersion) return get().openMailboxPage(web.mailbox)
      // First the message, so that a page that still has to load starts there.
      const known = mail().messages[listedMail(id)] ?? mail().messages[id]
      const place: [folder?: string, subject?: string] = known?.folder
        ? [known.folder, known.subject]
        : []
      if (answer) {
        window.atrium?.mailWebOpen?.(web.mailbox, web.key, place[0], place[1], answer)
      } else window.atrium?.mailWebOpen?.(web.mailbox, web.key, ...place)
      get().openMailboxPage(web.mailbox)
    },

    openMessageMail(id) {
      if (!readsHere(get(), id)) return get().openInPage(id)
      clearTimeout(resting)
      const m = mail()
      if (m.composing) get().closeComposer()
      if (get().view === 'today') {
        // That page has no reader of its own; closing the mail shows the same page beside the mailboxes.
        patch({ page: 'today', beside: false })
        get().setView('mail')
      }
      patch({ openId: id, cursorId: id, selected: NONE })
      void get()
        .loadMailBody(id, true)
        .then((body) => {
          if (body && mail().openId === id && mail().messages[id]?.unread)
            void get().markMail([id], { unread: false })
        })
      clearTimeout(preload)
      preload = setTimeout(() => {
        const list = mail().page || mail().beside ? NONE : listOf(mail(), mail().showing).ids
        const next = list[list.indexOf(id) + 1]
        if (mail().openId === id && next) void get().loadMailBody(next)
      }, 150)
    },

    closeMessageMail: () => patch({ openId: null, beside: false }),

    openInboxMail(id) {
      if (readsHere(get(), id)) {
        // The chat would count new messages as read while someone reads mail.
        get().closeConversation()
        patch({ beside: true })
      }
      set({ cursorKey: mailRowKey(id) })
      get().openMessageMail(id)
    },

    closeInboxMail() {
      if (!mailBeside(get())) return false
      if (mail().composing) get().closeComposer()
      else get().closeMessageMail()
      return true
    },

    loadMailBody(id, looking = false) {
      const web = webMailOf(id)
      const client = getClient().mail
      const date = mail().messages[id]?.date ?? 0
      let have: MailBody | undefined = mail().bodies[id]
      if (web && looking && have && date > (readUpTo.get(id) ?? 0)) {
        // Something new came in this conversation. Everything about the old one goes with it.
        have = undefined
        patch((m) => ({ bodies: omit(m.bodies, id) }))
      }
      const running = have ? Promise.resolve(have) : opening.get(id)
      if (running) {
        // It is here already; now the core hears that somebody looks at it.
        if (looking && peeked.delete(id))
          void running.then(() => client.get(id)).catch(() => undefined)
        return running
      }
      if (web && !looking) return Promise.resolve(null)
      if (!looking) peeked.add(id)
      // Trying again shows that it is busy.
      else if (mail().problems[id]) patch((m) => ({ problems: omit(m.problems, id) }))
      const job = (looking ? client.get(id) : client.peek(id))
        .then(
          (body) => {
            if (web) readUpTo.set(id, Math.max(date, body.date))
            patch((m) => {
              const keep = Object.entries(m.bodies)
              const old = keep.slice(0, Math.max(0, keep.length - MAX_BODIES + 1))
              const bodies = { ...m.bodies, [id]: body }
              for (const [key] of old) if (key !== m.openId) delete bodies[key]
              return {
                bodies,
                // A message from a notification may not be in any list yet. A row of a web mailbox is
                // about a whole conversation, so that stays as its page wrote it.
                messages: adopted(m.messages, [
                  web && m.messages[id] ? { ...m.messages[id], unread: body.unread } : body,
                ]),
                problems: omit(m.problems, id),
              }
            })
            return body
          },
          (error: unknown) => {
            const text = reason(error, 'This mail could not be opened')
            patch((m) => ({ problems: { ...m.problems, [id]: text } }))
            return null
          },
        )
        .finally(() => opening.delete(id))
      opening.set(id, job)
      return job
    },

    async loadMailPictures(id) {
      const before = mail().bodies[id]
      if (!before?.hidden_pictures || !webMailOf(id)) return
      const body = await getClient()
        .mail.pictures(id)
        .catch(() => null)
      // The conversation can be read again meanwhile. What was not found stays as it was.
      patch((m) => (body && m.bodies[id] === before ? { bodies: { ...m.bodies, [id]: body } } : {}))
    },

    moveMailCursor(delta) {
      const m = mail()
      const { ids, more } = listOf(m, m.showing)
      if (ids.length === 0 || m.page) return
      const at = ids.indexOf(m.cursorId ?? m.openId ?? '')
      const next = at < 0 ? 0 : Math.min(ids.length - 1, Math.max(0, at + delta))
      const id = ids[next]
      if (!id) return
      if (more && next > ids.length - 10) void get().loadMoreMail()
      // With a mail open the keys go from mail to mail; otherwise only the mark moves.
      if (m.openId && !m.composing && readsHere(get(), id)) {
        if (id !== m.openId) openNext(id)
      } else patch({ cursorId: id })
    },

    selectMail(id, range) {
      patch((m) => {
        const from = m.cursorId ?? m.openId
        const { ids } = listOf(m, m.showing)
        if (range && from) {
          const [a, b] = [ids.indexOf(from), ids.indexOf(id)]
          if (a >= 0 && b >= 0)
            return { cursorId: from, selected: ids.slice(Math.min(a, b), Math.max(a, b) + 1) }
        }
        return {
          cursorId: id,
          selected: m.selected.includes(id)
            ? m.selected.filter((x) => x !== id)
            : [...m.selected, id],
        }
      })
    },

    clearMailSelection: () => patch({ selected: NONE }),

    async markMail(wanted, change) {
      const all = listed(wanted)
      const keys = Object.keys(change) as (keyof typeof change)[]
      const ids = all.filter((id) => {
        const m = mail().messages[id]
        return m && keys.some((k) => m[k] !== change[k]) && !('starred' in change && pageOnly(id))
      })
      if ('starred' in change && all.some(pageOnly)) get().showToast(IN_PAGE, { tone: 'error' })
      if (ids.length === 0) return
      const { unread } = change
      const settled = countAhead(
        ids.flatMap((id) => {
          const m = mail().messages[id]
          if (!m || unread === undefined || m.unread === unread || !inInbox(m)) return []
          return [[m.mailbox_id, unread ? 1 : -1] as const]
        }),
      )
      for (const id of ids) marking.set(id, { ...marking.get(id), ...change })
      patch((m) => {
        const messages = { ...m.messages }
        for (const id of ids) {
          const old = messages[id]
          if (old) messages[id] = { ...old, ...change }
        }
        return { messages }
      })
      let problem: unknown = null
      for (const part of batches(ids)) {
        if (problem) break
        await getClient()
          .mail.mark(part, change)
          .catch((e: unknown) => (problem = e ?? new Error('')))
      }
      for (const id of ids) {
        const own = marking.get(id)
        if (own && keys.every((k) => own[k] === change[k])) marking.delete(id)
      }
      void settled()
      if (!problem) return
      get().showToast(reason(problem, 'That did not work'), { tone: 'error' })
      await reread()
      // The open one may be outside the list.
      patch((m) => {
        const messages = { ...m.messages }
        for (const id of ids) {
          const now = messages[id]
          const body = m.bodies[id]
          if (now && body && !listOf(m, m.showing).ids.includes(id))
            messages[id] = { ...now, unread: body.unread, starred: body.starred }
        }
        return { messages }
      })
    },

    async moveMail(wanted, to) {
      const start = mail()
      const all = listed(wanted)
      const role = 'role' in to ? to.role : to.folder.role
      const inTarget = (m: MailMessage): boolean => {
        const from = messageFolder(m, start.folders[m.mailbox_id])
        if ('role' in to) return from?.role === to.role
        return (
          m.mailbox_id !== to.folder.mailbox_id ||
          (m.web ? (m.folder ?? from?.id) : m.folder_id) === to.folder.id
        )
      }
      const inPage = 'role' in to && to.role !== 'archive' && to.role !== 'trash'
      if (inPage && all.some(pageOnly)) get().showToast(IN_PAGE, { tone: 'error' })
      const list = all.flatMap((id) => {
        const m = start.messages[id]
        return m && !inTarget(m) && !(inPage && pageOnly(m.id)) ? [m] : []
      })
      if (list.length === 0) return
      const ids = new Set(list.map((m) => m.id))
      const settled = countAhead(
        list.flatMap((m) => {
          const by = Number(role === 'inbox') - Number(inInbox(m))
          return m.unread && by !== 0 ? [[m.mailbox_id, by] as const] : []
        }),
      )
      takeOut(ids)
      // A text that is here already has to know too: pictures do not load by themselves in junk.
      const setJunk = (of: (id: string) => boolean | undefined): void =>
        patch((m) => ({
          bodies: Object.fromEntries(
            Object.entries(m.bodies).map(([id, b]) => [
              id,
              ids.has(id) ? { ...b, junk: of(id) } : b,
            ]),
          ),
        }))

      const work = (async () => {
        const target =
          'role' in to
            ? { role: to.role }
            : list[0]?.web &&
                (role === 'inbox' || role === 'trash' || role === 'junk' || role === 'archive')
              ? { role }
              : { folder_id: to.folder.id }
        for (const part of batches([...ids])) await getClient().mail.move(part, target)
      })()
      const [one, many] = role ? DONE[role] : DONE.sent
      const undo = (): void =>
        void work
          .then(() => moveBack(list, to))
          .then(() => {
            setJunk((id) => start.bodies[id]?.junk)
            get().showToast('Put back', { tone: 'done' })
          })
          .catch((e: unknown) =>
            get().showToast(reason(e, 'Could not put it back'), { tone: 'error' }),
          )
      // Atrium cannot put mail back in the page of Gmail.
      get().showToast(
        list.length === 1 ? one : many(list.length),
        list.some((m) => pageOnly(m.id)) ? {} : { undo },
      )
      try {
        await work
      } catch (error) {
        get().showToast(reason(error, 'That did not work'), { tone: 'error' })
        outAgain(ids, true)
        await reread()
        return
      } finally {
        void settled()
      }
      setJunk(() => role === 'junk')
      outAgain(ids)
      // In a search the mail can still be there, in its new place.
      if (mail().view.search.trim()) void reread()
    },

    async snoozeMail(all, until) {
      const ids = new Set(listed(all))
      if (ids.size === 0) return
      const client = getClient().mail
      if (until > 0) takeOut(ids)
      try {
        await client.snooze([...ids], until)
      } catch (error) {
        outAgain(ids, true)
        get().showToast(reason(error, 'That did not work'), { tone: 'error' })
        await reread()
        return
      }
      patch((m) => {
        const messages = { ...m.messages }
        for (const id of ids) {
          const old = messages[id]
          if (old) messages[id] = { ...old, snoozed_until: until || undefined }
        }
        return { messages }
      })
      outAgain(ids)
      if (until === 0) {
        get().showToast('Back in the inbox', { tone: 'done' })
        void reread()
        return
      }
      const when = formatWake(until, Date.now())
      get().showToast(
        ids.size === 1 ? `Comes back ${when}` : `${ids.size} mails come back ${when}`,
        { undo: () => void get().snoozeMail([...ids], 0) },
      )
      // A search finds it where it was.
      if (mail().view.search.trim()) void reread()
    },

    async patchMailbox(id, change) {
      const before = mail().boxes
      if (change.position !== undefined) {
        const box = before.find((b) => b.id === id)
        const rest = before.filter((b) => b.id !== id)
        if (box) rest.splice(change.position, 0, { ...box, group: change.group ?? box.group })
        patch({ boxes: sortBoxes(rest.map((b, i) => ({ ...b, position: i + 1 }))) })
      }
      try {
        putBox(await getClient().mail.change(id, change))
      } catch (error) {
        patch({ boxes: before })
        throw error
      }
    },

    mailboxAdded: (box) => putBox(box),

    setMailWeb(change) {
      const webSettings = { ...mail().webSettings, ...change }
      patch({ webSettings })
      saveMailWeb(webSettings)
    },

    mailWebState(state) {
      patch((m) => ({ web: { ...m.web, [state.id]: state } }))
      const box = mail().boxes.find((b) => b.id === state.id)
      if (!box || state.unread === null || !leads(get())) return
      // The page also counts what is snoozed here, so its numbers are compared with each other.
      const had = toldUnread(box)
      const said = box.page_unread ?? had
      const known = numbered.has(box.id) || said > 0
      numbered.add(box.id)
      if (state.unread === said) return
      const unread = Math.max(0, had + state.unread - said)
      // The first number after signing in is all that was there, not news.
      if (unread > had && known && box.notify) {
        const before = had
        clearTimeout(counting.get(box.id))
        counting.set(
          box.id,
          setTimeout(() => {
            const now = mail().boxes.find((b) => b.id === box.id)
            const fresh = (now ? toldUnread(now) : 0) - before
            if (!now?.notify || fresh <= 0 || !mayNotify()) return
            const text = fresh === 1 ? '1 new mail' : `${fresh} new mails`
            notify(
              now.name,
              text,
              `mailbox:${now.id}`,
              { ids: [], box: now.id, before },
              { box: now },
            )
          }, COUNT_MS),
        )
      }
      putBox({ ...box, unread, page_unread: state.unread })
      clearNotices()
      getClient()
        .mail.setUnread(box.id, state.unread)
        .catch(() => undefined)
    },

    startMail(fields) {
      if (get().soloKey) return null
      const { boxes, view, drafts, composing } = mail()
      const senders = boxes.filter(writesHere)
      const from =
        senders.find((b) => b.id === fields.mailboxId) ??
        senders.find((b) => b.id === view.mailbox) ??
        senders.find((b) => b.id === drafts.at(-1)?.mailboxId) ??
        senders.find((b) => b.kind === 'imap') ??
        senders[0]
      if (!from) {
        const own =
          'For Gmail on the web you write in its own page. Add a Gmail or IMAP mailbox to write here.'
        if (isWebVersion) {
          // A mailbox is added on the computer. When mail is not here, its page says why.
          if (!mailHere()) get().openMail()
          else
            get().showToast(
              boxes.length > 0 ? own : 'You add a mailbox in Atrium on your computer.',
            )
          return null
        }
        get().showToast(boxes.length > 0 ? own : 'Add a mailbox first', {
          action: { label: 'Add mailbox', run: () => get().openDialog({ type: 'mail-add' }) },
        })
        return null
      }
      const draft: MailDraft = {
        to: [],
        cc: [],
        bcc: [],
        subject: '',
        text: '',
        files: [],
        ...fields,
        id: newTxnId(),
        mailboxId: from.id,
        state: 'writing',
        start: '',
        at: Date.now(),
      }
      // What was written before has its signature already.
      const sign = !draft.replaces && !draft.planned && draft.signature === undefined
      const signature = sign ? mail().signatures[from.id] : ''
      if (sign && signature !== undefined)
        Object.assign(draft, { signature, text: addSignature(draft.text, signature) })
      draft.start = draftText(draft)
      if (composing) get().closeComposer()
      setDrafts([...mail().drafts, draft])
      if (draft.files.length > 0) void saveMailFiles(draft.id, draft.files)
      if (draft.html !== undefined) saveMailPage(draft.id, draft.html)
      if (get().view !== 'mail' && !mailBeside(get())) get().openMail()
      patch({ composing: draft.id })
      if (signature === undefined)
        void get()
          .mailSignature(from.id)
          .then((text) => {
            setDrafts(
              mail().drafts.map((d) => {
                if (d.id !== draft.id || d.mailboxId !== from.id || d.signature !== undefined)
                  return d
                const next = { ...d, signature: text, text: addSignature(d.text, text) }
                return isUntouched(d) ? { ...next, start: draftText(next) } : next
              }),
            )
          })
      return draft.id
    },

    keepDraft(draft) {
      setDrafts([...mail().drafts.filter((d) => d.id !== draft.id), draft], true)
    },

    restoreDraft(draft) {
      setDrafts([...mail().drafts.filter((d) => d.id !== draft.id), draft], true)
      if (draft.files.length > 0) void saveMailFiles(draft.id, draft.files)
      if (draft.html !== undefined) saveMailPage(draft.id, draft.html)
      get().resumeMail(draft.id)
    },

    async mailSignature(mailbox) {
      const known = mail().signatures[mailbox]
      if (known !== undefined) return known
      // Who asks at the same time gets the same answer, in the order in which they asked.
      const asking =
        signing.get(mailbox) ??
        getClient()
          .mail.signature(mailbox)
          .catch(() => null)
          .finally(() => signing.delete(mailbox))
      signing.set(mailbox, asking)
      const now = await asking
      if (now === null) return ''
      get().tookSignature(mailbox, now)
      return mail().signatures[mailbox] ?? ''
    },

    tookSignature(mailbox, now) {
      // With an older core the page of a web mailbox always puts its own signature under a mail.
      const web = mail().boxes.find((b) => b.id === mailbox)?.kind === 'web'
      const shown = !web || !!now.signs
      patch((m) => ({
        signatures: { ...m.signatures, [mailbox]: shown ? (now.full ?? now.text) : '' },
        signs: { ...m.signs, [mailbox]: shown ? signatureHtml(now) : '' },
        textOnly: !now.rich,
      }))
    },

    resumeMail(id) {
      if (mail().composing && mail().composing !== id) get().closeComposer()
      if (get().view !== 'mail' && !mailBeside(get())) get().openMail()
      patch({ composing: id })
    },

    patchDraft(id, change) {
      const now = change.state !== undefined
      setDrafts(
        mail().drafts.map((d) => (d.id === id ? { ...d, at: Date.now(), ...change } : d)),
        now,
      )
      if (change.files) void saveMailFiles(id, change.files)
      if (change.html !== undefined) saveMailPage(id, change.html)
    },

    dropDraft(id) {
      if (mail().composing === id) patch({ composing: null })
      setDrafts(
        mail().drafts.filter((d) => d.id !== id),
        true,
      )
      void saveMailFiles(id, [])
      dropMailPage(id)
    },

    closeComposer() {
      const id = mail().composing
      const draft = mail().drafts.find((d) => d.id === id)
      if (draft && isUntouched(draft)) get().dropDraft(draft.id)
      else patch({ composing: null })
    },
  }
}
