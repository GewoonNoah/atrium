import { freemem, totalmem } from 'node:os'
import { BrowserWindow, WebContentsView, net } from 'electron'
import type {
  MailWebAnswer,
  MailWebBounds,
  MailWebBox,
  MailWebChanged,
  MailWebDoubt,
  MailWebFolderChange,
  MailWebJob,
  MailWebPhotos,
  MailWebRecent,
  MailWebSettings,
  MailWebState,
  MailWebWhole,
  SignInChoices,
} from '../shared/ipc'
import { openTree, toFolder } from './mailWebFolders'
import { Final, MailJob, RECENT, SENT_PAGE_MS, type JobPage, type Part } from './mailWebJobs'
import { MailPage, wait } from './mailWebPage'
import { pickAccount, signIn, type SignInResult } from './mailWebSignIn'
import { OnePassword } from './onePassword'
import { choicesFor, isRef, sameSite } from './util/passwordFill'
import {
  clearMailSession,
  guardHelper,
  guardUserPage,
  mailSession,
  pagePreferences,
  removeLeftSessions,
  renewMailProxies,
} from './mailWebSession'
import {
  isMailId,
  parseBoxes,
  parseJob,
  parseMailBounds,
  parseMailSettings,
} from './util/mailWebArgs'
import { pagesFor, pagesNow, pagesToEnd } from './util/mailWebPool'
import {
  inboxTabs,
  inboxTotal,
  inSentItems,
  missingIn,
  parseRow,
  readFacts,
  showsInbox,
  tabsOf,
  unreadIn,
  unreadRows,
  wholeInbox,
  type Extent,
  type PageFacts,
  type RawRow,
  type Unread,
} from './util/mailWebRead'
import {
  atSentItems,
  isAdvertisement,
  isDeadSignIn,
  isHttps,
  messageUrl,
  onProvider,
  signInUrl,
  viewBounds,
} from './util/mailWebUrls'

/**
 * How often to look at a page: while it opens, right after its list changed, on the screen, and
 * awake but out of sight.
 */
const LOOK_MS = { loading: 250, changed: 400, visible: 1500, hidden: 3000 }
/** A page out of sight with more unread mail may draw this long, to put the new mail in its list. */
const NEWS_MS = 5000
/** The hidden page looks for new mail that a page does not list at most once in this time. */
const NEWS_AGAIN_MS = 60_000
/** After so many times without that mail, it waits for the next check. */
const NEWS_TRIES = 3
/** A page that does not draw but counts the same mail as before is read again after this long. */
const SAME_COUNT_MS = 30 * 60_000
/** Atrium starts a stuck sign-in again by itself at most once in this time. */
const RESTART_MS = 30_000
/** Choosing the account at the sign-in: not over and over when the page keeps asking. */
const PICK_AGAIN_MS = 10_000
const MAX_PICKS = 3
/** A list has to stay empty this long before the mail in it counts as gone. */
const EMPTY_MS = 6000
/** A page that showed the inbox less than this ago needs no other one to look. */
const KEEPS_UP_MS = 60_000
/** A mailbox without a sign-in is looked at again after this long: it may only have been a hitch. */
const SIGNED_OUT_AGAIN_MS = 20 * 60_000
/** A page on its way to the mail passes a sign-in page; one that stays there wants a person. */
const AWAY_MS = 4000
/** A page that shows no mail after this long is shown as it is. */
const OPEN_MS = 45_000
/** After the chats are on the screen, and before most people have gone to their mail. */
const FIRST_CHECK_MS = 2000
/** Between two pages that open by themselves, so the computer stays quick. */
const WAKE_GAP_MS = 400
const CHECK_PAGE_MS = 40_000
/** How long reading the inbox may take on top of the check. */
const RECENT_MS = 25_000
/** The core waits 60 s for a job. Later than that nobody hears the answer, so nothing may start. */
const JOB_MS = 55_000
/** A mail that somebody sends may take longer: a slow page, a second try, or others before it. */
const SEND_JOB_MS = 160_000
/** With less time than this left there is no second try. */
const AGAIN_NEEDS_MS = 50_000
/** With files: the page sends each of them to its server first. The core waits a little longer. */
const FILES_JOB_MS = 225_000
/** Reading one folder for the archive. The core waits a little longer. */
const QUIET_MS = 2 * 60_000
/** Finding a mail of the archive in the page of a person. */
const SHOW_MS = 30_000
/** One job often follows another: reading after a search, an answer after reading. */
const LINGER_MS = 3 * 60_000
/** When to look for the photos that the hidden page loads after a job: they come after the text. */
const PHOTOS_MS = [800, 2500, 6000]
/** The core takes 1 MB at once. In characters of base64. */
const PHOTOS_AT_ONCE = 500_000
/** Leave a moment to open a result before a background check takes the page. */
const FOLLOW_UP_MS = 2000
/** Outlook can hold a mail back for 10 s after Send, and needs its page for that. */
const AFTER_SEND_MS = 12_000
/** A change in a page that is awake: longer than this and the hidden page would have been as fast. */
const QUICK_MS = 15_000
const QUICK = ['archive', 'trash', 'seen', 'unread', 'star', 'unstar'] as const
/** The hidden page needs a while to load, so with less than this left it does not start. */
const HIDDEN_NEEDS_MS = 5000
/** Reading a mail in a page that is awake, before the hidden page tries it. */
const AWAKE_READ_MS = 10_000
/** Going back to the part of the inbox that was open: how long after the last job, and at most. */
const BACK_AFTER_MS = 1500
const BACK_MS = 5000
const ANSWERS: readonly MailWebAnswer[] = ['reply', 'replyAll', 'forward']
/** A search in a page that is awake, before the hidden page tries it. */
const AWAKE_SEARCH_MS = 15_000
/** How long a person must have been away from a page before Atrium searches in it. */
const LEFT_MS = 60_000
/** After a change an awake page can show the old count this long. */
const RECOUNT_MS = 10_000
const PAGE_SIZE = { width: 1280, height: 900 }
/** The page for jobs is higher: a list only has the rows that fit, so this saves scrolling. */
const HELPER_SIZE = { width: 1280, height: 1800 }
const HELPER_FPS = 8

interface Awake {
  box: MailWebBox
  view: WebContentsView
  page: MailPage
  windows: Set<BrowserWindow>
  lastUsed: number
  openedAt: number
  awaySince: number
  sentToSignIn: boolean
  /** When Atrium last started a sign-in again by itself. */
  restartedAt: number
  composing: boolean
  timer: NodeJS.Timeout | null
  /** What the list was at the last look, and what was told of it. */
  list: string
  told: string
  /** Since when the list is like that. */
  listSince: number
  /** When each part of the inbox was last seen here. */
  inboxAt: Map<string, number>
  /** The unread mail in each part of the inbox, as it was last seen here. */
  unreadIn: Map<string, string[]>
  /** What was unread when nothing was missing in the list. */
  known: Unread | null
  /** Atrium is looking for mail that the page counts but does not list. */
  finding: boolean
  /** It counts mail that no list here has yet, and how often Atrium looked for that. */
  missed: boolean
  tries: number
  /** When Atrium last read its whole inbox, here or in the hidden page. */
  wholeAt: number
  /** When the hidden page last had to do that. */
  foundAt: number
  /** How much mail the page said there was when the hidden page last read all of it, and when. */
  readAs: string
  readAt: number
  /** Which tabs were selected when the page first had these. */
  tabs: Map<string, string>
  /** A person has seen it. Until then Atrium may switch its tabs to read them. */
  used: boolean
  /** Atrium is reading its inbox. */
  reading: boolean
  /** Atrium selected the mail that is open there, and nobody has looked at the page since. */
  opened: boolean
  /** The part of the inbox to go back to, after a job in the other one. */
  part?: Part
  backTimer?: ReturnType<typeof setTimeout>
  /** How much work needs it to draw while it is out of sight. */
  drawing: number
  /** Atrium made it show its folders. Once: after that it is up to the person. */
  treeOpened: boolean
}

interface Helper extends JobPage {
  box: MailWebBox
  win: BrowserWindow
  timer: NodeJS.Timeout | null
  /** A mail may still be on its way out until then. */
  restUntil: number
  keepUntil?: number
}

const moreUnread = (before: MailWebState, unread: number | null): boolean =>
  (unread ?? 0) > (before.unread ?? 0)

/** A new name is no reason to open the page again. */
const samePage = (a: MailWebBox | undefined, b: MailWebBox): boolean =>
  a?.id === b.id && a.url === b.url && a.session === b.session

export interface MailWebOptions {
  mainWindow: () => BrowserWindow | null
  changed: (state: MailWebState) => void
  recent: (list: MailWebRecent) => void
  photos: (list: MailWebPhotos) => void
}

/**
 * The mailboxes that run in the web page of their provider. At most `awake` of them have a page,
 * and next to those there is at most one hidden page, for a job or to look for new mail. That one
 * is separate so that it never touches what a person is looking at or writing.
 *
 * As long as there is room, looking for new mail opens the page that a person would get, and leaves
 * it awake. So a mailbox is there at once, tells new mail by itself, and small changes need no page
 * that has to load first.
 */
export class MailWeb {
  private boxes = new Map<string, MailWebBox>()
  private settings: MailWebSettings = { awake: 1, checkMinutes: 0 }
  private readonly states = new Map<string, MailWebState>()
  /** From when the count of a page is told once more after a change, also when it is the same. */
  private readonly recounts = new Map<string, number>()
  private readonly awake = new Map<string, Awake>()
  private readonly opening = new Set<string>()
  private readonly ending = new Set<Promise<void>>()
  /** The page on the screen, and the window it is in: the main one or one with a page of its own. */
  private visible: { id: string; bounds: MailWebBounds; win: BrowserWindow } | null = null
  private helper: Helper | null = null
  private helperQueue: Promise<unknown> = Promise.resolve()
  private jobsWaiting = 0
  /** For which mailbox the last of those is. */
  private nextBox = ''
  private readonly jobs = new Map<string, Promise<unknown>>()
  /** The message with which the page of a mailbox opens. */
  private readonly startAt = new Map<string, string>()
  private checkTimer: NodeJS.Timeout | null = null
  /** Atrium chooses how many pages stay. */
  private choose = true
  private started = false
  private checking = false
  private readonly watched = new WeakSet<BrowserWindow>()

  constructor(private readonly options: MailWebOptions) {}

  async sync(rawBoxes: unknown, rawSettings: unknown): Promise<void> {
    const boxes = parseBoxes(rawBoxes)
    const asked = parseMailSettings(rawSettings)
    if (!boxes || !asked) throw new Error('Invalid mailboxes')
    const settings = { ...asked, awake: asked.awake || pagesFor(totalmem()) }
    this.choose = asked.awake === 0

    const before = this.boxes
    this.boxes = new Map(boxes.map((box) => [box.id, box]))
    const checksChanged = settings.checkMinutes !== this.settings.checkMinutes
    this.settings = settings

    for (const old of before.values()) {
      const now = this.boxes.get(old.id)
      if (now && samePage(now, old)) {
        const page = this.awake.get(old.id)
        if (page) page.box = now
        continue
      }
      this.sleep(old.id)
      if (this.helper?.box.id === old.id) this.endHelper()
      this.states.delete(old.id)
      if (this.visible?.id !== old.id) continue
      if (now) void this.wake(now)
      else this.visible = null
    }
    const used = new Set(boxes.map((box) => box.session))
    const gone = new Set([...before.values()].map((b) => b.session).filter((s) => !used.has(s)))
    for (const id of gone) await clearMailSession(id).catch(() => undefined)
    // An empty list can also mean that the core has not answered yet: then keep every sign-in.
    if (!this.started && boxes.length > 0) {
      this.started = true
      await removeLeftSessions([...used])
    }

    this.makeRoom()
    // The window may have loaded again: tell it everything.
    for (const box of boxes) this.options.changed(this.state(box.id))
    if (checksChanged) this.planCheck(FIRST_CHECK_MS)
  }

  show(id: unknown, rawBounds: unknown, win = this.options.mainWindow()): void {
    const bounds = parseMailBounds(rawBounds)
    const box = isMailId(id) ? this.boxes.get(id) : undefined
    if (!box || !bounds || !win) return
    const again = this.visible?.id === box.id && this.visible.win === win
    if (!again) this.hide()
    this.visible = { id: box.id, bounds, win }
    const page = this.awake.get(box.id)
    if (page) this.place(page)
    // A page that failed opens again when someone comes back to it, not on every new size.
    else if (!again || this.state(box.id).status !== 'failed') void this.wake(box)
  }

  /** Someone points at a mailbox and will probably open it: that is a head start for its page. */
  soon(id: unknown): void {
    const box = isMailId(id) ? this.boxes.get(id) : undefined
    if (!box || this.awake.has(box.id) || this.state(box.id).status === 'signed_out') return
    if (this.hasRoom(box.id)) void this.wake(box, true)
    else {
      // No page has to go for someone who only points: then just the connection.
      void mailSession(box.session).then((ses) => ses.preconnect({ url: box.url, numSockets: 2 }))
    }
  }

  /** With a window: only when the page is in that one. */
  hide(win?: BrowserWindow): void {
    if (win && this.visible?.win !== win) return
    const page = this.visible && this.awake.get(this.visible.id)
    this.visible = null
    if (page) {
      page.lastUsed = Date.now()
      this.putAway(page)
    }
    this.makeRoom()
  }

  private readonly passwords = new OnePassword()
  private signingIn = false
  /** How often and when Atrium chose the account, by sign-in. */
  private readonly picks = new Map<string, { times: number; at: number }>()
  private readonly signedOutAt = new Map<string, number>()

  /** Chooses the account of the mailbox when that is all that the sign-in asks. */
  private async pick(box: MailWebBox, page: MailPage): Promise<boolean> {
    const before = this.picks.get(box.session) ?? { times: 0, at: 0 }
    if (this.signingIn || !box.account || before.times >= MAX_PICKS) return false
    if (Date.now() - before.at < PICK_AGAIN_MS) return false
    if (!(await pickAccount(page.contents, box.account))) return false
    this.picks.set(box.session, { times: before.times + 1, at: Date.now() })
    return true
  }

  /** Opens a folder of a mailbox in its page, which may still have to open. */
  async openFolder(id: unknown, key: unknown, change: unknown = 'open'): Promise<boolean> {
    const box = isMailId(id) ? this.boxes.get(id) : undefined
    if (!box || typeof key !== 'string' || !key || key.length > 1000) return false
    const how = (['open', 'expand', 'collapse'] as MailWebFolderChange[]).find((c) => c === change)
    if (!how) return false
    const until = Date.now() + 12_000
    const page = await this.readyPage(box.id, until)
    // Never away from a mail that somebody is writing.
    if (!page || page.composing) return false
    page.used = true
    if (box.provider === 'gmail-web') {
      if (!/^#[\w/%+.-]{1,200}$/.test(key)) return false
      const here = new URL(page.page.url)
      here.hash = key
      page.page.go(here.href)
    } else if (!(await toFolder(page.page, key, how, Math.max(until, Date.now() + 4000))))
      return false
    this.look(page, LOOK_MS.loading)
    return true
  }

  /** The logins in 1Password that fit the page that is open now. */
  async logins(id: unknown, address: unknown): Promise<SignInChoices> {
    const { url } = this.openPage(id).page
    const mine = typeof address === 'string' ? address.slice(0, 320) : ''
    const logins = await this.passwords.logins((so) => !!choicesFor(so, url, mine).auto)
    return choicesFor(logins, url, mine)
  }

  /** Signs in with one of them. Only on the page in front of the person, and one at a time. */
  async signInWith(id: unknown, ref: unknown): Promise<SignInResult> {
    const page = this.openPage(id)
    if (!isRef(ref)) throw new Error('That is not a login of 1Password.')
    if (this.signingIn) throw new Error('Atrium is already signing in.')
    this.signingIn = true
    try {
      const secrets = await this.passwords.secrets(ref)
      if (!secrets.urls.some((u) => sameSite(page.page.url, u)))
        throw new Error('This login in 1Password is not for this page.')
      return await signIn(
        page.page.contents,
        secrets,
        () => onProvider(page.box, page.page.url),
        async () => (await this.passwords.secrets(ref)).code,
      )
    } finally {
      this.signingIn = false
    }
  }

  private openPage(id: unknown): Awake {
    const box = isMailId(id) ? this.boxes.get(id) : undefined
    const page = box && this.awake.get(box.id)
    if (!page || !page.page.alive || this.visible?.id !== page.box.id)
      throw new Error('Open the mailbox first.')
    if (!isHttps(page.page.url)) throw new Error('This page is not secure, so nothing is typed.')
    return page
  }

  action(id: unknown, action: unknown): void {
    const box = isMailId(id) ? this.boxes.get(id) : undefined
    if (!box) return
    const page = this.awake.get(box.id)
    if (!page) {
      if (this.visible?.id === box.id && (action === 'reload' || action === 'home')) {
        void this.wake(box)
      }
      return
    }
    const { contents } = page.page
    if (action === 'reload') this.reload(page)
    else if (action === 'home') this.restart(page)
    else if (action === 'back' && contents.navigationHistory.canGoBack()) {
      contents.navigationHistory.goBack()
    } else return
    this.look(page, LOOK_MS.loading)
  }

  /** Opens the mailbox from the start, which also starts a sign-in again. */
  private restart(page: Awake): void {
    this.picks.delete(page.box.session)
    page.sentToSignIn = false
    page.page.go(page.box.url)
  }

  /** A sign-in starts again: its steps are answers to a form, and those do not load twice. */
  private reload(page: Awake): void {
    if (onProvider(page.box, page.page.url)) page.page.contents.reload()
    else this.restart(page)
  }

  /** Leaves an error of the sign-in that has no way on. Not over and over when it comes back. */
  private async leaveDeadSignIn(page: Awake): Promise<void> {
    const { url } = page.page
    if (onProvider(page.box, url) || Date.now() - page.restartedAt < RESTART_MS) return
    if (!isDeadSignIn(url, await page.page.text()) || page.page.url !== url) return
    page.restartedAt = Date.now()
    this.restart(page)
  }

  /**
   * Opens a message in the page that the person sees next. `folder` and `subject` help to find it,
   * and `answer` starts an answer to it.
   */
  open(id: unknown, key: unknown, folder?: unknown, subject?: unknown, answer?: unknown): void {
    const box = isMailId(id) ? this.boxes.get(id) : undefined
    if (!box || typeof key !== 'string' || !key || key.length > 2048) return
    const short = (text: unknown): string | undefined =>
      typeof text === 'string' && text && text.length <= 1000 ? text : undefined
    const near = { path: short(folder), subject: short(subject) }
    const page = this.awake.get(box.id)
    const url = messageUrl(box, key, page?.page.url)
    const how = ANSWERS.find((known) => known === answer)
    if (how) {
      if (!page && url && !near.path) this.startAt.set(box.id, url)
      const { path, subject: about } = near
      void this.showFrom(box, key, { ...(path && { path }), ...(about && { subject: about }) }, how)
      return
    }
    // Outlook has an address only for mail in the inbox.
    if (near.path && box.provider !== 'gmail-web') {
      void this.showFrom(box, key, {
        path: near.path,
        ...(near.subject && { subject: near.subject }),
      })
      return
    }
    if (!page) {
      if (url) this.startAt.set(box.id, url)
      return
    }
    // Never away from a mail that somebody is writing.
    if (page.composing) return
    page.used = true
    void (async () => {
      const pressed =
        page.page.kind !== 'gmail' && (await page.page.call<boolean>('open', page.page.kind, key))
      if (!pressed && url && this.awake.get(box.id) === page && !page.composing) page.page.go(url)
    })()
  }

  private showing = 0

  /** Opens a mail in the folder where it was seen, in the page of the person. */
  private async showFrom(
    box: MailWebBox,
    key: string,
    near: { path?: string; subject?: string },
    answer?: MailWebAnswer,
  ): Promise<void> {
    const turn = (this.showing += 1)
    const page = await this.readyPage(box.id, Date.now() + SHOW_MS)
    if (!page || page.composing || this.showing !== turn) return
    // What is known of it can be seconds old.
    if (answer && (await page.page.facts())?.composing !== false) return
    page.used = true
    const state: JobPage = {
      ...{ page: page.page, at: 'browsing', pressedSend: false },
      // Another mail was chosen, or the person went on to something else.
      stopped: () => this.showing !== turn || page.composing || this.awake.get(box.id) !== page,
    }
    const job = new MailJob(box, state, Date.now() + SHOW_MS)
    await (answer ? job.answer(key, near, answer) : job.show(key, near)).catch(() => false)
    if (this.awake.get(box.id) === page) this.look(page, LOOK_MS.loading)
  }

  /** The page of a mailbox once its mail is there. */
  private async readyPage(id: string, until: number): Promise<Awake | undefined> {
    let page = this.awake.get(id)
    while (!(page?.page.alive && this.state(id).status === 'ready') && Date.now() < until) {
      await wait(300)
      page = this.awake.get(id)
    }
    return page?.page.alive ? page : undefined
  }

  /** Looks in all mailboxes now, for a person who asks. */
  checkNow(): void {
    if (this.checking) return
    this.planCheck(0, true)
    for (const page of this.awake.values()) {
      page.told = ''
      this.look(page, 300)
    }
  }

  async signOut(id: unknown): Promise<void> {
    const box = isMailId(id) ? this.boxes.get(id) : undefined
    if (!box) throw new Error('That mailbox is not in Atrium any more.')
    const shared = [...this.boxes.values()].filter((other) => other.session === box.session)
    for (const other of shared) {
      this.sleep(other.id)
      if (this.helper?.box.id === other.id) this.endHelper()
    }
    await clearMailSession(box.session)
    for (const other of shared) this.set(other.id, { status: 'signed_out', unread: null })
    const shown = shared.find((other) => other.id === this.visible?.id)
    if (shown) await this.wake(shown)
  }

  /** Does one job. The same job again gives the same answer: it is never done twice. */
  run(raw: unknown): Promise<unknown> {
    const job = parseJob(raw)
    if (!job) return Promise.reject(new Error('Atrium cannot do this in a web mailbox.'))
    const box = this.boxes.get(job.mailbox_id)
    if (!box) return Promise.reject(new Error('That mailbox is not in Atrium any more.'))
    const known = this.jobs.get(job.id)
    if (known) return known

    if (job.action === 'warm') return this.warm(box)
    if (job.quiet) return this.runQuiet(box, job)
    const files = !!job.mail?.files?.length || !!job.with?.length
    const until = Date.now() + (files ? FILES_JOB_MS : job.action === 'send' ? SEND_JOB_MS : JOB_MS)
    const answer = this.answerTo(box, job, until).then((done) => {
      this.changed(job, done)
      return done
    })
    this.jobs.set(job.id, answer)
    if (this.jobs.size > 200) this.jobs.delete(this.jobs.keys().next().value ?? '')
    return answer
  }

  /** First in the page that is awake, and what cannot be done there in the hidden one. */
  private async answerTo(box: MailWebBox, job: MailWebJob, until: number): Promise<unknown> {
    if (job.keys) return this.changeAll(box, job, job.keys, until)
    if (job.action === 'list' && !job.path && (!job.folder || job.folder === 'inbox')) {
      const page = this.awake.get(box.id)
      if (page && (await this.isFree(page))) {
        const list = await this.inAwake(box, Date.now() + RECENT_MS, true, (work) =>
          work.run(job).catch(() => null),
        )
        if (list) return list
      }
    }
    // The last job may have left exactly the page we need, even when the window cannot draw.
    const helper = this.helper
    if (
      helper?.timer &&
      !helper.pressedSend &&
      !this.jobsWaiting &&
      helper.page.alive &&
      helper.page.kind === 'outlook' &&
      samePage(helper.box, box) &&
      (helper.at === 'inbox' || helper.at === 'browsing')
    ) {
      const sent =
        !job.check &&
        inSentItems(job) &&
        (helper.at === 'inbox' ? job.action === 'list' : atSentItems(box, helper.page.url))
      if (sent || job.action === 'search') return this.runHidden(box, job, until)
    }
    const awake =
      job.action === 'search' || inSentItems(job)
        ? this.browseAwake(box, job)
        : job.action === 'recent'
          ? this.inAwake(box, Date.now() + RECENT_MS, true, (work) =>
              work.run(job).catch(() => null),
            )
          : job.whole
            ? this.readAwake(box, job)
            : job.action === 'pictures' || job.action === 'file'
              ? this.getAwake(box, job, until)
              : this.quick(box, job)
    return (await awake) ?? this.runHidden(box, job, until)
  }

  /** What Outlook loaded before a change is old now, in every page of the mailbox. */
  private changed({ mailbox_id: id, action, key, keys }: MailWebJob, answer: unknown): void {
    const away = action === 'archive' || action === 'trash' || action === 'move'
    const helper = this.helper?.box.id === id ? this.helper.page : undefined
    const done = keys ? (answer as MailWebChanged).done : key ? [key] : []
    for (const page of [this.awake.get(id)?.page, helper]) {
      for (const one of done) {
        if (away) page?.data.forget(one)
        if (action === 'seen' || action === 'unread') {
          page?.data.mark(one, { unread: action === 'unread' })
        }
        if (action === 'star' || action === 'unstar') {
          page?.data.mark(one, { starred: action === 'star' })
        }
      }
    }
    // The core counted the change already, so the number from before it may not be told again.
    if (done.length > 0 && (away || action === 'seen' || action === 'unread')) {
      if (this.awake.has(id)) this.recounts.set(id, Date.now() + RECOUNT_MS)
      else this.set(id, { unread: null })
    }
    // Other mail came up in the list, which would show here only after a while.
    const awake = this.awake.get(id)
    if (awake && action === 'recent') this.wasRead(awake)
    if (awake && done.length > 0 && away) {
      this.look(awake, LOOK_MS.visible)
    }
  }

  /** Changes several mails. What was done is always told, also when the rest did not work. */
  private async changeAll(
    box: MailWebBox,
    job: MailWebJob,
    keys: NonNullable<MailWebJob['keys']>,
    until: number,
  ): Promise<MailWebChanged> {
    const change = QUICK.find((action) => action === job.action)
    const first = change
      ? await this.inAwake(box, until, true, (work) => work.quickAll(keys, change))
      : null
    if (first?.error || first?.left.length === 0) return first
    const done = first?.done ?? []
    const left = keys.filter(({ key }) => !done.includes(key))
    try {
      const rest = (await this.runHidden(box, { ...job, keys: left }, until)) as MailWebChanged
      return { ...rest, done: [...done, ...rest.done] }
    } catch (e) {
      // Only out of time: the rest can go in a next job.
      const late = done.length > 0 && Date.now() > until - HIDDEN_NEEDS_MS
      const error = e instanceof Error ? e.message : String(e)
      return { done, left: left.map(({ key }) => key), ...(!late && { error }) }
    }
  }

  /**
   * Somebody writes a mail in Atrium: opens the hidden page for it, so that Send has no page to wait
   * for. It gives way to work for another mailbox, and says nothing when it does not work.
   */
  private async warm(box: MailWebBox): Promise<null> {
    if (this.jobsWaiting > 0 || box.provider === 'gmail-web') return null
    return this.inTurn(async () => {
      const resting = (this.helper?.restUntil ?? 0) > Date.now()
      if (this.jobsWaiting > 0 || resting || !net.isOnline() || !this.boxes.has(box.id)) return null
      if (this.state(box.id).status === 'signed_out') return null
      const helper = await this.openHelper(box)
      helper.pressedSend = false
      helper.stopped = () => this.jobsWaiting > 0 && this.nextBox !== box.id
      let ok = helper.at === 'inbox' || helper.at === 'browsing'
      try {
        if (!ok) await new MailJob(box, helper, Date.now() + CHECK_PAGE_MS).toInbox()
        ok = true
      } catch {
        // Sending opens a new page then, and says what is wrong.
      } finally {
        delete helper.stopped
        this.restHelper(helper, ok)
      }
      return null
    })
  }

  /** Work that nobody waits for, in the hidden page. It gives way to everything else. */
  private runQuiet(box: MailWebBox, job: MailWebJob): Promise<unknown> {
    const stopped = (): boolean => this.jobsWaiting > 0
    return this.inBackground(async () => {
      const resting = (this.helper?.restUntil ?? 0) > Date.now()
      if (stopped() || resting || !net.isOnline() || !this.boxes.has(box.id)) {
        throw new Error('Atrium was busy with other mail.')
      }
      const helper = await this.openHelper(box)
      helper.pressedSend = false
      helper.stopped = stopped
      let ok = false
      try {
        const result = await new MailJob(box, helper, Date.now() + QUIET_MS).run(job)
        ok = true
        return result
      } finally {
        delete helper.stopped
        // Stopped halfway the page is still good, for the job that wants it.
        this.restHelper(helper, ok || stopped())
      }
    })
  }

  /**
   * A small change in the page that is awake, when nobody looks at it. null when that cannot be done
   * there without opening the mail, which could tell its sender that it was read.
   */
  private async quick(box: MailWebBox, job: MailWebJob): Promise<{ done: true } | null> {
    const change = QUICK.find((action) => action === job.action)
    const { key } = job
    if (!change || !key) return null
    const part = job.near?.tab
    // Nothing else may work there while it goes to the other part of the inbox.
    return this.inAwake(box, Date.now() + QUICK_MS, !!part, (work) => work.quick(key, change, part))
  }

  /**
   * Works in the inbox of the page that is awake, when nobody looks at it. null when that is not
   * there, or not free. `alone`: more than one press, so nothing else may work there meanwhile.
   */
  private async inAwake<T>(
    box: MailWebBox,
    until: number,
    alone: boolean,
    task: (work: MailJob) => Promise<T | null>,
  ): Promise<T | null> {
    const page = this.awake.get(box.id)
    if (!page || page.page.kind === 'gmail') return null
    // Reading the inbox stops for a job, and another job is soon done.
    const hold = alone || page.reading
    if (hold) this.jobsWaiting += 1
    try {
      for (let i = 0; page.reading && i < 20; i += 1) await wait(100)
      return await this.workIn(page, until, alone, task)
    } finally {
      if (hold) this.jobsWaiting -= 1
      // Mostly more follows for the same mail, such as marking it as read.
      if (page.part) {
        if (page.backTimer) clearTimeout(page.backTimer)
        page.backTimer = setTimeout(() => void this.backToPart(page), BACK_AFTER_MS)
      }
    }
  }

  /** Shows the part of the inbox again that was open before a job, once no other job waits. */
  private async backToPart(page: Awake): Promise<void> {
    const { box, part } = page
    if (!part || page.reading || page.composing || this.jobsWaiting > 0) return
    page.part = undefined
    if (this.awake.get(box.id) !== page || !this.draw(page)) return
    page.reading = true
    try {
      const state: JobPage = {
        ...{ page: page.page, at: 'inbox', pressedSend: false },
        // A job that comes now waits for the rows: halfway they are still those of the other part.
        stopped: () => this.awake.get(box.id) !== page,
      }
      await new MailJob(box, state, Date.now() + BACK_MS).toPart(part)
    } catch {
      // The part is chosen by then. Only its rows were not waited for.
    } finally {
      page.reading = false
      this.drawn(page)
    }
  }

  private async workIn<T>(
    page: Awake,
    until: number,
    alone: boolean,
    task: (work: MailJob) => Promise<T | null>,
  ): Promise<T | null> {
    const { box } = page
    if (this.awake.get(box.id) !== page) return null
    if (this.visible?.id === box.id || page.reading || page.composing) return null
    if (page.windows.size > 0 || this.state(box.id).status !== 'ready') return null
    if (alone) page.reading = true
    const draws = await this.drawNow(page, true)
    // Somebody can have opened it meanwhile.
    if (!draws || this.visible?.id === box.id) {
      if (draws) this.drawn(page)
      if (alone) page.reading = false
      return null
    }
    const state: JobPage = {
      ...{ page: page.page, at: 'inbox', pressedSend: false },
      stopped: () => this.visible?.id === box.id || this.awake.get(box.id) !== page,
    }
    try {
      const facts = await page.page.facts()
      if (!facts || facts.composing || !showsInbox(box, facts)) return null
      const done = await task(new MailJob(box, state, until))
      // Somebody who came to look at the page meanwhile has the last word.
      if (state.opened && this.visible?.id !== box.id) page.opened = true
      return done
    } finally {
      page.part ??= state.part
      if (alone) page.reading = false
      this.drawn(page)
    }
  }

  /**
   * Reads a conversation in the page that is awake: what Outlook loaded is there at once, and else a
   * press on the row loads it. null when the hidden page has to do it.
   */
  private readAwake(box: MailWebBox, job: MailWebJob): Promise<MailWebWhole | null> {
    return this.inAwake(box, Date.now() + AWAKE_READ_MS, true, (work) =>
      work.wholeHere(job.key ?? '', job.near?.tab).catch(() => null),
    )
  }

  /** Pictures and files of a mail, from the page that is awake: it mostly shows that mail already. */
  private getAwake(box: MailWebBox, job: MailWebJob, until: number): Promise<unknown> {
    const { key = '', name = '', near } = job
    return this.inAwake<unknown>(box, until, true, (work) =>
      job.action === 'file'
        ? work.fileHere(key, name, near?.tab)
        : work.picturesHere(key, near?.tab, job.cids),
    )
  }

  /**
   * Searches or visits Sent Items in an idle page, then returns to the inbox. Only an explicit
   * read may open a message. The hidden page handles anything we cannot do here.
   */
  private async browseAwake(box: MailWebBox, job: MailWebJob): Promise<unknown> {
    const page = this.awake.get(box.id)
    const sent = job.action !== 'search'
    if (!page || page.page.kind === 'gmail' || (sent ? box.provider === 'owa' : job.folder))
      return null
    const taken = (): boolean => this.visible?.id === box.id || this.awake.get(box.id) !== page
    // Reading the inbox stops for a job.
    this.jobsWaiting += 1
    try {
      for (let i = 0; page.reading && i < 20; i += 1) await wait(100)
      if (taken() || page.reading || page.composing || page.windows.size > 0) return null
      if (this.state(box.id).status !== 'ready') return null
      page.reading = true
      // Reading checks that Outlook replaced the rows and drew the requested key itself.
      if (!(job.whole ? this.draw(page) : await this.drawNow(page, true))) {
        page.reading = false
        return null
      }
      try {
        if (!(await this.isLeft(page)) || taken()) return null
        const state: JobPage = {
          ...{ page: page.page, at: sent ? 'inbox' : 'browsing', pressedSend: false },
          stopped: taken,
        }
        const ms = job.whole ? AWAKE_READ_MS : sent ? SENT_PAGE_MS : AWAKE_SEARCH_MS
        const work = new MailJob(box, state, Date.now() + ms)
        const result = job.whole
          ? work.readSentHere(job.key ?? '', job.near?.path)
          : sent
            ? work.sentHere(job.limit ?? 25, job.path)
            : work.run(job)
        const found = await result.catch(() => null)
        if (state.at !== 'inbox' && !taken()) {
          const back = new MailJob(box, state, Date.now() + AWAKE_SEARCH_MS)
          await back.toInbox().catch(() => undefined)
        }
        return taken() ? null : found
      } finally {
        page.reading = false
        this.drawn(page)
      }
    } finally {
      this.jobsWaiting -= 1
    }
  }

  /** Whether Atrium may go through the inbox of a page: nobody looks at it or left something there. */
  private async isFree(page: Awake): Promise<boolean> {
    const taken = (): boolean => this.visible?.id === page.box.id || this.inUse(page)
    return !taken() && (await this.isLeft(page)) && !taken()
  }

  /** Whether a page shows only the top of the inbox, so that a search there takes nothing away. */
  private async isLeft(page: Awake): Promise<boolean> {
    if (page.used && Date.now() - page.lastUsed < LEFT_MS) return false
    const facts = await page.page.facts()
    if (!facts || facts.composing || !showsInbox(page.box, facts)) return false
    if (!page.used) return true
    if (inboxTabs(facts)?.selected === 'other') return false
    const { kind } = page.page
    const [top, rows] = await Promise.all([
      page.page.call<boolean>('atTop', kind),
      page.page.call<RawRow[]>('rows', kind),
    ])
    return top === true && !!rows && (page.opened || !rows.some((row) => row.selected))
  }

  private runHidden(box: MailWebBox, job: MailWebJob, until: number): Promise<unknown> {
    this.jobsWaiting += 1
    this.nextBox = box.id
    return this.inTurn(async () => {
      this.jobsWaiting -= 1
      if (!this.boxes.has(box.id)) throw new Error('That mailbox is not in Atrium any more.')
      await this.rested()
      if (Date.now() > until - HIDDEN_NEEDS_MS) {
        throw new Error('Atrium was busy with other mail. Nothing was done; try again in a moment.')
      }
      for (let careful = false; ; careful = true) {
        const helper = await this.openHelper(box)
        Object.assign(helper, { pressedSend: false, isOut: false, looksOut: undefined, careful })
        let ok = false
        try {
          const result = await new MailJob(box, helper, until).run(job)
          if (
            helper.page.kind === 'outlook' &&
            (job.action === 'list' || job.action === 'search' || job.action === 'read')
          )
            helper.keepUntil = Date.now() + FOLLOW_UP_MS
          // After a failure the next job gets a new page.
          ok = !(job.keys && (result as MailWebChanged).error)
          return result
        } catch (error) {
          // An error loses everything but its text on the way to the window, and this must not get lost.
          if (helper.pressedSend) {
            const message = error instanceof Error ? error.message : String(error)
            return { maybeSent: true, error: message } satisfies MailWebDoubt
          }
          // Before Send nothing can go out twice, and in a new page it mostly works.
          const again = job.action === 'send' && !careful && !(error instanceof Final)
          if (!again || !net.isOnline() || until - Date.now() < AGAIN_NEEDS_MS) throw error
        } finally {
          this.restHelper(helper, ok)
        }
      }
    })
  }

  /** Waits until the page that sent a mail can go: Outlook may still be holding that mail back. */
  private async rested(): Promise<void> {
    const { helper } = this
    while (helper && helper === this.helper && helper.restUntil > Date.now()) {
      if (helper.page.alive && (await helper.looksOut?.())) helper.restUntil = 0
      else await wait(Math.min(250, Math.max(0, helper.restUntil - Date.now())))
    }
  }

  /** The proxy changed: pages that are open would keep using the old one. */
  proxyChanged(): void {
    void renewMailProxies()
  }

  /** Ends every page; the sign-ins stay. */
  stop(): void {
    if (this.checkTimer) clearTimeout(this.checkTimer)
    this.checkTimer = null
    this.endHelper()
    for (const id of [...this.awake.keys()]) this.sleep(id)
    this.visible = null
  }

  /** For a window that opens later than the main one. */
  allStates(): MailWebState[] {
    return [...this.boxes.keys()].map((id) => this.state(id))
  }

  private state(id: string): MailWebState {
    return this.states.get(id) ?? { id, status: 'asleep', unread: null }
  }

  private set(id: string, next: Partial<MailWebState>): void {
    if (!this.boxes.has(id)) return
    const old = this.state(id)
    const state = { ...old, ...next }
    if (state.status === 'signed_out') {
      if (old.status !== 'signed_out') this.signedOutAt.set(id, Date.now())
    } else if (state.status !== 'loading') this.signedOutAt.delete(id)
    const recount =
      typeof next.unread === 'number' && Date.now() > (this.recounts.get(id) ?? Infinity)
    if (recount) this.recounts.delete(id)
    if (
      !recount &&
      this.states.has(id) &&
      state.status === old.status &&
      state.unread === old.unread &&
      JSON.stringify(state.folders) === JSON.stringify(old.folders)
    )
      return
    this.states.set(id, state)
    this.options.changed(state)
  }

  // The pages a person uses.

  /** Whether one more page can be awake without ending another. */
  private hasRoom(id: string): boolean {
    const opening = [...this.opening].filter((other) => other !== id).length
    return this.awake.size + opening < this.limit()
  }

  /** How many pages may be awake now. A number that somebody chose stays that number. */
  private limit(): number {
    const { awake } = this.settings
    // What macOS calls free leaves out most of what a program can get.
    if (!this.choose || process.platform === 'darwin') return awake
    return pagesNow(awake, this.awake.size, { total: totalmem(), free: freemem() })
  }

  /** Being written in, or read by a job: not one to end for a little memory. */
  private inUse(page: Awake): boolean {
    return page.composing || page.windows.size > 0 || page.reading
  }

  /** Opens the page of a mailbox that a person looks at, or `ahead` of that while there is room. */
  private async wake(box: MailWebBox, ahead = false): Promise<void> {
    if (this.awake.has(box.id) || this.opening.has(box.id)) return
    const wanted = (): boolean =>
      samePage(this.boxes.get(box.id), box) &&
      (this.visible?.id === box.id || (ahead && this.hasRoom(box.id)))
    this.opening.add(box.id)
    let ses
    try {
      ses = await mailSession(box.session)
      // Someone may have gone on to another mailbox in the meantime.
      if (!wanted()) return
      this.makeRoom(1)
      // First out, then in: also for a moment there is no page too many.
      await Promise.race([Promise.all(this.ending), wait(1000)])
    } finally {
      this.opening.delete(box.id)
    }
    if (!wanted()) return

    const view = new WebContentsView({
      webPreferences: {
        ...pagePreferences(ses, box),
        // A page that opens by itself must not take the keyboard from someone who is typing.
        focusOnNavigation: this.visible?.id === box.id,
      },
    })
    view.setBackgroundColor('#ffffff')
    const contents = view.webContents
    // Outlook plays a sound for new mail. Atrium tells that itself, with the sound of the person.
    contents.setAudioMuted(true)
    const page: Awake = {
      box,
      view,
      page: new MailPage(contents, box),
      windows: new Set(),
      lastUsed: Date.now(),
      openedAt: Date.now(),
      awaySince: 0,
      sentToSignIn: false,
      restartedAt: 0,
      composing: false,
      timer: null,
      list: '',
      told: '',
      listSince: 0,
      inboxAt: new Map(),
      unreadIn: new Map(),
      known: null,
      finding: false,
      missed: false,
      tries: 0,
      wholeAt: 0,
      foundAt: 0,
      readAs: '',
      readAt: 0,
      tabs: new Map(),
      used: false,
      reading: false,
      opened: false,
      drawing: 0,
      treeOpened: false,
    }
    this.awake.set(box.id, page)
    guardUserPage(contents, box, page.windows, () => this.visible?.id === box.id)
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      const key = input.key.toLowerCase()
      const history = contents.navigationHistory
      if (key === 'f5' || ((input.control || input.meta) && !input.alt && key === 'r')) {
        this.reload(page)
      } else if (input.alt && key === 'arrowleft' && history.canGoBack()) history.goBack()
      else return
      event.preventDefault()
    })
    const soon = (): void => this.look(page, 100)
    contents.on('page-title-updated', soon)
    contents.on('did-navigate', soon)
    contents.on('did-navigate-in-page', soon)
    contents.on('did-fail-load', soon)
    contents.on('render-process-gone', soon)
    contents.on('did-finish-load', () => void this.leaveDeadSignIn(page))
    page.page.onFormGone = () => {
      if (Date.now() - page.restartedAt < RESTART_MS) return false
      page.restartedAt = Date.now()
      // Not in the middle of the load that just failed.
      setImmediate(() => page.page.alive && this.restart(page))
      return true
    }
    this.set(box.id, { status: 'loading' })
    page.page.go(this.startAt.get(box.id) ?? box.url)
    this.startAt.delete(box.id)
    if (this.visible?.id === box.id) this.place(page)
    this.look(page, LOOK_MS.loading)
  }

  private place(page: Awake): void {
    if (!this.visible) return
    const { win } = this.visible
    this.watch(win)
    page.lastUsed = Date.now()
    page.used = true
    page.opened = false
    void this.backToPart(page)
    // Later it would take the list away from under somebody who reads there.
    page.part = undefined
    const [width = 0, height = 0] = win.getContentSize()
    const zoom = win.webContents.getZoomFactor()
    page.view.setBounds(viewBounds(this.visible.bounds, zoom, { width, height }))
    // Adding it takes it out of another window.
    if (!win.contentView.children.includes(page.view)) win.contentView.addChildView(page.view)
    else if (page.drawing === 0) return
    this.look(page, LOOK_MS.loading)
  }

  /**
   * Lets a page out of sight draw, because web mail fills its list only then: with one pixel in the
   * corner of the window. False when the window itself is not on the screen. Ends with `drawn`.
   */
  private draw(page: Awake): boolean {
    const win = this.options.mainWindow()
    if (!win || !this.canDraw()) return false
    this.watch(win)
    page.drawing += 1
    this.putAway(page)
    return true
  }

  private canDraw(): boolean {
    const win = this.options.mainWindow()
    return !!win?.isVisible() && !win.isMinimized()
  }

  /**
   * The same, when the page really draws. A window counts as visible while the screen is off or locked,
   * on another workspace and behind other windows, and then nothing in it is drawn.
   */
  private async drawNow(page: Awake, quick = false): Promise<boolean> {
    if (!this.draw(page)) return false
    if (await page.page.call<boolean>('paints', quick)) return true
    this.drawn(page)
    return false
  }

  private drawn(page: Awake): void {
    page.drawing -= 1
    this.putAway(page)
  }

  /** Where a page belongs that nobody looks at: out of the window, or in its corner to draw. */
  private putAway(page: Awake): void {
    const { box, view } = page
    if (this.visible?.id === box.id || this.awake.get(box.id) !== page) return
    const win = this.options.mainWindow()
    if (page.drawing === 0 || !win) return this.takeOut(page)
    const [width = 0, height = 0] = win.getContentSize()
    view.setBounds({ x: width - 1, y: height - 1, ...PAGE_SIZE })
    if (!win.contentView.children.includes(view)) win.contentView.addChildView(view)
  }

  /** Out of the window Chromium treats the page as hidden, and slows it down. */
  private takeOut(page: Awake): void {
    for (const win of BrowserWindow.getAllWindows())
      if (win.contentView.children.includes(page.view)) win.contentView.removeChildView(page.view)
  }

  private watch(win: BrowserWindow): void {
    if (this.watched.has(win)) return
    this.watched.add(win)
    const main = win === this.options.mainWindow()
    // Before the window is gone, or it would take the page with it.
    if (!main) win.on('close', () => this.hide(win))
    win.on('closed', () => {
      if (main) this.stop()
      else this.hide(win)
    })
    win.on('resize', () => {
      for (const page of this.awake.values()) if (page.drawing > 0) this.putAway(page)
    })
    // The window loads again: it asks for the page when it has drawn its place.
    win.webContents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) this.hide(win)
    })
  }

  private makeRoom(room = 0): void {
    const pages = [...this.awake.values()].map((page) => ({
      id: page.box.id,
      lastUsed: page.lastUsed,
      visible: page.box.id === this.visible?.id,
      busy: this.inUse(page),
    }))
    const needed = pages.filter((page) => page.visible || page.busy).length + room
    const limit = Math.max(this.limit(), Math.min(this.settings.awake, needed))
    for (const id of pagesToEnd(pages, limit, room)) this.sleep(id)
  }

  private sleep(id: string, status: MailWebState['status'] = 'asleep'): void {
    const page = this.awake.get(id)
    if (!page) return
    this.awake.delete(id)
    if (page.timer) clearTimeout(page.timer)
    for (const win of page.windows) win.destroy()
    this.takeOut(page)
    const { webContents } = page.view
    if (!webContents.isDestroyed()) {
      const ended = new Promise<void>((resolve) => webContents.once('destroyed', () => resolve()))
      this.ending.add(ended)
      void ended.then(() => this.ending.delete(ended))
      webContents.close()
    }
    const signedOut = this.state(id).status === 'signed_out'
    this.set(id, { status: status === 'asleep' && signedOut ? 'signed_out' : status })
  }

  private look(page: Awake, ms: number): void {
    if (page.timer) clearTimeout(page.timer)
    page.timer = setTimeout(() => {
      page.timer = null
      void this.observe(page)
    }, ms)
  }

  private async observe(page: Awake): Promise<void> {
    const { box } = page
    const here = (): boolean => this.awake.get(box.id) === page
    if (this.visible?.id !== box.id) await this.backToPart(page)
    const facts = await page.page.facts()
    let changed = false
    if (!here()) return
    if (!page.page.alive) {
      // Its place in the window goes back to Atrium, which can say what is wrong.
      this.sleep(box.id, 'failed')
      return
    }
    if (page.timer) return
    if (facts) {
      page.composing = facts.composing
      const { status: read, unread, folders } = readFacts(box, facts)
      let status = read
      if (status !== 'elsewhere' || page.page.contents.isLoading()) page.awaySince = 0
      else if (await this.pick(box, page.page)) page.awaySince = 0
      else page.awaySince ||= Date.now()
      if (status === 'elsewhere') {
        const address = signInUrl(box)
        if (address && !page.sentToSignIn && isAdvertisement(facts.url)) {
          page.sentToSignIn = true
          page.page.go(address)
        }
        const stays = page.awaySince > 0 && Date.now() - page.awaySince > AWAY_MS
        status = stays ? 'signed_out' : 'loading'
      }
      if (status === 'loading' && Date.now() - page.openedAt > OPEN_MS) status = 'ready'
      const before = this.state(box.id)
      const news = status === 'ready' && before.status === 'ready' && moreUnread(before, unread)
      // No number in a page that is still opening says nothing about the one of before.
      this.set(box.id, status === 'loading' ? { status } : { status, unread, folders })
      if (status === 'ready') {
        this.picks.delete(box.session)
        if (!page.treeOpened && !folders?.some((f) => f.open !== undefined || f.selected)) {
          page.treeOpened = await openTree(page.page, facts)
        }
        this.signedIn(box)
        if (news) void this.drawNews(page)
        changed = await this.readList(page, facts)
        if (!here()) return
        void this.tellPhotos(box, page.page)
        this.follow(page)
        if (page.timer) return
      }
    }
    const loading = this.state(box.id).status === 'loading'
    const visible = this.visible?.id === box.id
    if (!visible) {
      this.makeRoom()
      if (!here()) return
    }
    const { loading: opens, changed: again, visible: seen, hidden } = LOOK_MS
    const soon = changed || (!visible && page.drawing > 0)
    this.look(page, loading ? opens : soon ? again : visible ? seen : hidden)
  }

  /** Out of sight a page counts its new mail, but only puts it in the list when it draws. */
  private async drawNews(page: Awake, ms = NEWS_MS): Promise<void> {
    if (this.visible?.id === page.box.id || page.drawing > 0 || !this.draw(page)) return
    await wait(ms)
    this.drawn(page)
  }

  private unreadOf(page: Awake): Unread | null {
    const { unread } = this.state(page.box.id)
    // The number can come later than the folders, but not later than the list.
    if (unread === null || page.inboxAt.size === 0) return null
    return { count: unread, rows: [...page.unreadIn.values()].flat() }
  }

  /**
   * Outlook counts the unread mail of the whole inbox, but lists one part of it, and nothing new while
   * it cannot draw or shows another folder. So more unread mail than came in the list is somewhere else.
   */
  private follow(page: Awake): void {
    if (page.finding || page.page.kind === 'gmail') return
    const now = this.unreadOf(page)
    if (now && now.count <= now.rows.length) page.missed = false
    if (page.known && now && now.count > page.known.count) {
      void this.findNews(page, page.known).catch(() => undefined)
    } else if (now) page.known = now
  }

  /** All of the inbox is known now, so what its page told before is old. */
  private wasRead(page: Awake): void {
    page.wholeAt = Date.now()
    page.missed = false
    page.told = ''
  }

  private async findNews(page: Awake, known: Unread): Promise<void> {
    const { box } = page
    const from = Date.now()
    const here = (): boolean => this.awake.get(box.id) === page
    const listed = (): boolean => {
      const now = this.unreadOf(page)
      return !!now && missingIn(known, now) <= 0
    }
    // Somebody asked for it meanwhile, or it came in the list after all.
    const found = (): boolean => page.wholeAt > from || listed()
    page.finding = true
    page.missed = true
    let now: Unread | null = known
    let gaveUp = false
    try {
      // A page that does not draw never puts it in its list, so there is nothing to wait for.
      if (await this.drawNow(page)) {
        await page.page.poll(async () => !here() || found(), Date.now() + NEWS_MS)
        this.drawn(page)
      }
      now = this.unreadOf(page)
      if (found() || !here()) return
      const free = (await this.isFree(page)) && (await this.drawNow(page))
      if (free) this.drawn(page)
      if (!free) {
        // Somebody who wants no pages that open by themselves does not get one for this either.
        gaveUp = this.settings.checkMinutes <= 0
        if (gaveUp) return
        const again = page.foundAt + NEWS_AGAIN_MS
        await page.page.poll(async () => !here() || found(), again, 1000)
        if (found() || !here()) {
          now = this.unreadOf(page)
          return
        }
        page.foundAt = Date.now()
      }
      // Mail that comes from now on may be too late for this look.
      now = this.unreadOf(page)
      if (here() && net.isOnline()) await this.checkInTurn(box.id)
    } finally {
      page.missed = !found()
      page.tries = page.missed ? page.tries + 1 : 0
      // Otherwise it still counts as new, so the next look tries again.
      if (!page.missed || gaveUp || page.tries >= NEWS_TRIES) {
        page.known = now
        page.tries = 0
      }
      page.finding = false
    }
  }

  /**
   * Passes on the start of the inbox while that is on the screen. True when the list just changed:
   * it counts when it is still the same at the next look, so that one should come soon.
   */
  private async readList(page: Awake, facts: PageFacts): Promise<boolean> {
    if (facts.composing || !showsInbox(page.box, facts)) return false
    const parts = inboxTabs(facts)
    if (!parts) {
      // Perhaps parts of the inbox in a language that Atrium does not know: then only the first one,
      // or mail would seem to come and go with every click.
      const { all, selected } = tabsOf(facts)
      if (!page.tabs.has(all)) page.tabs.set(all, selected)
      if (page.tabs.get(all) !== selected) return false
    }
    // Between two parts, neither is selected.
    if (parts && !parts.selected) return false
    const [top, raw, extent] = await Promise.all([
      page.page.call<boolean>('atTop', page.page.kind),
      page.page.call<RawRow[]>('rows', page.page.kind),
      page.page.call<Extent>('extent', page.page.kind),
    ])
    if (!top || !raw || !extent) return false
    const complete = wholeInbox(page.box, facts, raw.length, extent)
    if (complete === null) {
      page.list = ''
      return false
    }
    const messages = await page.page.exact(raw.map((row) => parseRow(row, facts.lang)))
    const tab = parts?.selected ?? ''
    const list = JSON.stringify([tab, complete, messages])
    // The rows change a moment after the tab does, so a list counts when it is still the same.
    const same = page.list === list
    if (!same) page.listSince = Date.now()
    page.list = list
    if (!same || (raw.length === 0 && Date.now() - page.listSince < EMPTY_MS)) return true
    // An old list would take away the mail that the hidden page found meanwhile.
    if (page.told !== list && !(await page.page.call<boolean>('paints'))) {
      page.list = ''
      void this.drawNews(page, raw.length === 0 ? EMPTY_MS + NEWS_MS : NEWS_MS)
      return false
    }
    if (this.awake.get(page.box.id) !== page) return false
    page.inboxAt.set(tab, Date.now())
    page.unreadIn.set(tab, unreadRows(messages))
    if (page.told === list) return false
    page.told = list
    this.options.recent({ id: page.box.id, tab, complete, messages })
    return false
  }

  /** Shared mailboxes use the same sign-in, so new mail can be looked for there again. */
  private signedIn(box: MailWebBox): void {
    for (const other of this.boxes.values()) {
      if (other.session !== box.session || this.awake.has(other.id)) continue
      if (this.state(other.id).status === 'signed_out') this.set(other.id, { status: 'asleep' })
    }
  }

  // The one hidden page.

  private inTurn<T>(task: () => Promise<T>): Promise<T> {
    const turn = this.helperQueue.then(task, task)
    this.helperQueue = turn.catch(() => undefined)
    return turn
  }

  /** Release the queue between clicks. A continuous stream of reads may delay a check up to 10 s. */
  private async inBackground<T>(task: () => Promise<T>): Promise<T> {
    const until = Date.now() + 10_000
    for (;;) {
      const turn = await this.inTurn(async () => {
        const left = Math.min(until, this.helper?.keepUntil ?? 0) - Date.now()
        return left > 0 ? { left } : { result: await task() }
      })
      if (turn.left === undefined) return turn.result
      await wait(turn.left)
    }
  }

  private async openHelper(box: MailWebBox): Promise<Helper> {
    const old = this.helper
    if (old && samePage(old.box, box) && old.page.alive) {
      if (old.timer) clearTimeout(old.timer)
      old.timer = null
      old.win.webContents.setBackgroundThrottling(false)
      return old
    }
    this.endHelper()
    const ses = await mailSession(box.session)
    // Drawn off the screen: a page that draws nothing at all does not fill its list. No pictures,
    // which is lighter and tells no sender that a mail was read.
    const win = new BrowserWindow({
      show: false,
      ...HELPER_SIZE,
      webPreferences: {
        ...pagePreferences(ses, box),
        offscreen: true,
        backgroundThrottling: false,
        images: false,
        spellcheck: false,
      },
    })
    win.webContents.setFrameRate(HELPER_FPS)
    win.webContents.setAudioMuted(true)
    guardHelper(win.webContents)
    const page = new MailPage(win.webContents, box)
    this.helper = {
      helper: true,
      ...{ box, win, page, at: 'new', timer: null, pressedSend: false, restUntil: 0 },
      pick: () => this.pick(box, page),
    }
    return this.helper
  }

  private restHelper(helper: Helper, ok: boolean): void {
    if (this.helper !== helper) return
    if (helper.pressedSend) helper.restUntil = helper.isOut ? 0 : Date.now() + AFTER_SEND_MS
    else if (!ok || !helper.page.alive) {
      this.endHelper()
      return
    }
    if (!helper.win.isDestroyed()) {
      helper.win.webContents.setFrameRate(HELPER_FPS)
      helper.win.webContents.setBackgroundThrottling(true)
    }
    helper.timer = setTimeout(() => {
      if (this.helper === helper) this.endHelper()
    }, LINGER_MS)
    void this.photosAfter(helper)
  }

  private async photosAfter(helper: Helper): Promise<void> {
    let waited = 0
    for (const ms of PHOTOS_MS) {
      await wait(ms - waited)
      waited = ms
      if (this.helper !== helper || !helper.page.alive) return
      await this.tellPhotos(helper.box, helper.page)
    }
  }

  /** Passes on the photos of people that the page loaded for itself. */
  private async tellPhotos({ id }: MailWebBox, page: MailPage): Promise<void> {
    let photos: MailWebPhotos['photos'] = []
    let size = 0
    for (const photo of await page.photos()) {
      if (photos.length > 0 && size + photo.data.length > PHOTOS_AT_ONCE) {
        this.options.photos({ id, photos })
        photos = []
        size = 0
      }
      photos.push(photo)
      size += photo.data.length
    }
    if (photos.length > 0 && this.boxes.has(id)) this.options.photos({ id, photos })
  }

  private endHelper(): void {
    const helper = this.helper
    this.helper = null
    if (helper?.timer) clearTimeout(helper.timer)
    if (helper && !helper.win.isDestroyed()) helper.win.destroy()
  }

  // Looking for new mail in mailboxes without a page.

  private planCheck(ms: number, asked = false): void {
    if (this.checkTimer) clearTimeout(this.checkTimer)
    this.checkTimer = null
    if (this.settings.checkMinutes <= 0 && !asked) return
    this.checkTimer = setTimeout(() => {
      this.checking = true
      void this.checkAll().finally(() => {
        this.checking = false
        // Stopped, or planned anew, while it was busy.
        if (this.checkTimer) this.planCheck(this.settings.checkMinutes * 60_000)
      })
    }, ms)
  }

  /** Opens as many pages as may stay, so that they load while the first ones are read. */
  private async wakeAll(): Promise<void> {
    for (const box of [...this.boxes.values()]) {
      if (!net.isOnline() || !this.checkTimer || this.jobsWaiting > 0) return
      if (this.awake.has(box.id) || !this.hasRoom(box.id)) continue
      if (this.state(box.id).status === 'signed_out') continue
      await this.wakeAhead(box)
      await wait(WAKE_GAP_MS)
    }
  }

  private async checkAll(): Promise<void> {
    await this.wakeAll()
    for (const { id } of [...this.boxes.values()]) {
      if (!net.isOnline() || !this.checkTimer) return
      await this.checkInTurn(id)
    }
  }

  /** Jobs go first; the same mailbox gets its turn after them. */
  private async checkInTurn(id: string): Promise<void> {
    for (let left = 5; left > 0; left -= 1) {
      while (this.jobsWaiting > 0) await wait(500)
      if (await this.inBackground(() => this.check(id))) return
    }
  }

  private async wakeAhead(box: MailWebBox): Promise<void> {
    const win = this.options.mainWindow()
    if (win?.isVisible() && !win.isMinimized()) await this.wake(box, true)
  }

  /** What a page says of its inbox, which is right also when it does not draw. */
  private async countsOf(page: Awake): Promise<string> {
    const facts = await page.page.facts()
    const total = facts && inboxTotal(facts)
    return facts && total !== undefined ? `${total} ${unreadIn(facts)}` : ''
  }

  /**
   * Reads the inbox in a page that nobody uses. False when a job came in between, and null when the
   * page did not show its lists.
   */
  private async readAhead(page: Awake): Promise<boolean | null> {
    const { id } = page.box
    const { used } = page
    // From here on it tells whether somebody came meanwhile.
    page.used = false
    const left = (): boolean => page.used || this.awake.get(id) !== page
    page.reading = true
    try {
      const status = await page.page.poll(async () => {
        if (left() || this.jobsWaiting > 0) return 'interrupted'
        const { status } = this.state(id)
        return status === 'ready' || status === 'signed_out' ? status : null
      }, Date.now() + CHECK_PAGE_MS)
      if (status === 'interrupted') return left()
      // It would only grow old there: signing in starts with a new page.
      if (status === 'signed_out') this.sleep(id)
      if (status !== 'ready') return true
      if (!(await page.page.call<boolean>('paints', true))) return null
      const state: JobPage = {
        ...{ page: page.page, at: 'inbox', pressedSend: false },
        stopped: () => left() || this.jobsWaiting > 0,
      }
      const parts = await new MailJob(page.box, state, Date.now() + RECENT_MS)
        .recent(RECENT)
        .catch(() => [])
      if (this.boxes.has(id)) for (const part of parts) this.options.recent({ id, ...part })
      if (parts.length > 0) this.wasRead(page)
      if (page.used) await this.toFirstPart(page)
      if (parts.length === 0 && !left()) return this.jobsWaiting > 0 ? false : null
      return true
    } finally {
      page.used ||= used
      page.reading = false
      this.drawn(page)
    }
  }

  /** For somebody who came while Atrium was reading the other part of the inbox. */
  private async toFirstPart(page: Awake): Promise<void> {
    const [facts, rows] = await Promise.all([
      page.page.facts(),
      page.page.call<RawRow[]>('rows', page.page.kind),
    ])
    // Never away from a mail that is open.
    if (facts?.composing !== false || !rows || rows.some((row) => row.selected)) return
    if (this.awake.get(page.box.id) !== page) return
    const state: JobPage = { page: page.page, at: 'inbox', pressedSend: false }
    const work = new MailJob(page.box, state, Date.now() + BACK_MS)
    await work.toPart('focused').catch(() => undefined)
  }

  /**
   * Whether the page of a person showed all parts of its inbox lately. It can be at another folder
   * or at one part of the inbox for hours, and then only the hidden page sees what came in or went.
   */
  private keepsUp(page: Awake): boolean {
    // The list can be the same for hours because the page does not draw.
    if (page.missed) return false
    const since = Date.now() - Math.max(this.settings.checkMinutes * 60_000, KEEPS_UP_MS)
    const seen = (tab: string): boolean => (page.inboxAt.get(tab) ?? 0) > since
    return seen('') || (seen('focused') && seen('other'))
  }

  /** False when a job came in between. */
  private async check(id: string): Promise<boolean> {
    const box = this.boxes.get(id)
    // Nobody can sign in here, so a mailbox that is signed out waits for a person. Now and then it is
    // tried again: a slow connection can look the same.
    if (!box) return true
    if (this.state(id).status === 'signed_out') {
      if (Date.now() - (this.signedOutAt.get(id) ?? 0) < SIGNED_OUT_AGAIN_MS) return true
      this.signedOutAt.set(id, Date.now())
    }
    let own = this.awake.get(id)
    const news = !!own?.finding
    if (own?.used && !news && this.keepsUp(own)) return true
    const free = !!own?.used && (await this.isFree(own))
    if (free || (!own?.used && (own || this.hasRoom(id)))) {
      await this.wakeAhead(box)
      const page = this.awake.get(id)
      if (!page || (page.used && !free)) return true
      // Without a window on the screen it draws nothing, and the hidden page has to look.
      const read = this.draw(page) ? await this.readAhead(page) : null
      if (read !== null) return read
    }
    own = this.awake.get(id)
    const counts = own ? await this.countsOf(own) : ''
    if (own && counts && counts === own.readAs && Date.now() - own.readAt < SAME_COUNT_MS) {
      if (!(await this.drawNow(own))) return true
      this.drawn(own)
    }
    if (this.helper && this.helper.restUntil > Date.now()) await wait(AFTER_SEND_MS)
    this.endHelper()
    const helper = await this.openHelper(box)
    const { page } = helper
    page.go(box.url)
    const until = Date.now() + CHECK_PAGE_MS
    let away = 0
    let readySince = 0
    try {
      const found = await page.poll(async () => {
        if (this.jobsWaiting > 0) return 'interrupted'
        const facts = await page.facts()
        if (!facts) return null
        const { status, unread, folders } = readFacts(box, facts)
        if (status !== 'elsewhere' || page.contents.isLoading()) away = 0
        else if (await this.pick(box, page)) away = 0
        else away ||= Date.now()
        if (status === 'signed_out' || (away && Date.now() - away > AWAY_MS)) {
          return { status: 'signed_out' as const, unread: null }
        }
        if (status !== 'ready') return null
        readySince ||= Date.now()
        // The number can come a moment after the folders.
        const settled = Date.now() - readySince > (unread ? 0 : 2000)
        return settled ? { status: 'asleep' as const, unread, folders } : null
      }, until)
      if (found === 'interrupted') return false
      // Someone may have opened it meanwhile; then its own page knows better.
      const tell = (state: Partial<MailWebState>): void => {
        if (!this.awake.has(id)) this.set(id, state)
      }
      // The number waits for the mail that it counts, so that both are there at once.
      if (found) tell(found.status === 'asleep' ? { status: found.status } : found)
      if (found?.status === 'asleep') {
        helper.at = 'inbox'
        let reading = true
        const jobComes = async (): Promise<null> => {
          while (reading && this.jobsWaiting === 0) await wait(200)
          return null
        }
        const parts = await Promise.race([
          new MailJob(box, helper, Date.now() + RECENT_MS).recent(RECENT).catch(() => []),
          jobComes(),
        ])
        reading = false
        if (!parts) {
          tell(found)
          return false
        }
        if (!this.boxes.has(id)) return true
        for (const part of parts) this.options.recent({ id, ...part })
        tell(found)
        // What its own page told before is old now.
        const page = this.awake.get(id)
        if (page && page === own && parts.length > 0) {
          page.readAs = counts
          page.readAt = Date.now()
        }
        if (page && parts.length > 0) this.wasRead(page)
      }
      return true
    } finally {
      this.endHelper()
    }
  }
}
