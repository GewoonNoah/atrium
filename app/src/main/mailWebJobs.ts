import type {
  MailWebAnswer,
  MailWebBox,
  MailWebChanged,
  MailWebFile,
  MailWebFolder,
  MailWebJob,
  MailWebNear,
  MailWebPart,
  MailWebPicture,
  MailWebPlace,
  MailWebRecent,
  MailWebWhole,
  MailWebNode,
} from '../shared/ipc'
import { openAll, openTree, toFolder } from './mailWebFolders'
import { wait, type MailPage } from './mailWebPage'
import { expectFile } from './mailWebSession'
import { isWhole, parsePerson, wholeOf } from './util/mailWebData'
import { parseMailDate } from './util/mailWebDate'
import {
  COMMANDS,
  SAVED_WORDS,
  bodyHas,
  bodyHolds,
  goesOnWith,
  INSIDE,
  goesTo,
  foldersNamed,
  foldersOf,
  inboxKey,
  inboxName,
  inboxTabs,
  inboxTotal,
  inSentItems,
  isSentIn,
  moveStep,
  nodeWords,
  notAsAsked,
  pictureLine,
  readFacts,
  saysSaved,
  saysSent,
  sentFolder,
  showsInbox,
  signatureAfter,
  sameSign,
  signatureIn,
  stepTo,
  tidy,
  type ComposeFacts,
  type PageSign,
  type MailRow,
  type MoveRow,
  type Notices,
  type Question,
  type Wanted,
} from './util/mailWebRead'
import {
  atSentItems,
  composeUrl,
  folderUrl,
  gmailSearchUrl,
  messageUrl,
  sharedAddress,
} from './util/mailWebUrls'

/** An empty list looks the same as one that is still on its way. */
const EMPTY_MS = 6000
/** Confirm a non-empty list quickly. Empty lists and changes of folder can take seconds. */
const ROWS_MS = 40
/** Draw the next rows sooner while scrolling. The helper slows down again after the job. */
const SCROLL_FPS = 24
const FIND_MS = 12_000
/** Give a stalled Sent Items list a fresh page promptly. */
export const SENT_PAGE_MS = 2000
/** How long a page may take to start searching, and then to find something. */
const SEARCH_MS = 15_000
/** Nothing found, once the page no longer says that it is searching. */
const NONE_MS = 1500
const EFFECT_MS = 8000
const NOTICE_MS = 15_000
/** The same where the sent mail is in the same page: looking there does not disturb the sending. */
const PROOF_MS = 30_000
/** Between two looks at the page while it writes or sends a mail. Each takes a few milliseconds. */
const WRITE_STEP_MS = 60
/** Whoever sends a mail gets a new page when this one shows nothing for so long. */
const PATIENCE_MS = 40_000
/** The list of sent mail, in a page that has loaded. An empty one takes the longest. */
const SENT_LIST_MS = 9000
/** The page presses nothing twice in this time, so a slow folder is not asked for over and over. */
const PRESS_AGAIN_MS = 3000
/** How long a window that asks something has to stay before it counts. */
const ASKS_MS = 1200
/** Sending starts only with this much time left to see what comes of it. */
const SEND_NEEDS_MS = 20_000
/** How often to look in the sent mail when the page says nothing, and how long between two looks. */
const SENT_LOOKS = 3
const SENT_AGAIN_MS = 2000
/** A signature can come a moment after the mail opens. */
const SIGN_MS = 2500
const PICTURE_MS = 8000
/** How long a page may take to show a file that was given to it, before it gets it another way. */
const FILE_SHOWN_MS = 8000
/** How long it may take to send that file to its server. */
const FILE_SENT_MS = 150_000
/** Less than a script can be, and whole bytes in base64. */
const FILE_PIECE = 1_000_000
/** Opening all folders of a mailbox with hundreds of them. */
const TREE_MS = 25_000
/** So few mails fit in the page at once. */
const FIT = 20
/**
 * How long nothing new may come before it is the end of a folder. Outlook gets a long list in parts,
 * and now and then one of those takes seconds.
 */
const endOf = (total = Infinity): number => (total <= FIT ? 1 : Math.min(12_000, 2000 + total * 20))
/** The next part of a list that Outlook says is longer. */
const MORE_MS = 6000
/** Older than this, a list that Outlook loaded says nothing about what is below the rows in view. */
const FRESH_MS = 60_000
/** How long the other part of the inbox may still show rows of the one before. */
const TAB_MS = 4000
/** How long Outlook may take to load a conversation, before the page itself is read. */
const TALK_MS = 2500
const TALK_STEP_MS = 50
/** With less time than this left, no next mail is changed: it could end halfway. */
const CHANGE_NEEDS_MS = 8000
/** How much of the inbox is read to know what is new. */
export const RECENT = 30
/** How long the page may take to get the pictures inside a mail, and to show that there are any. */
const PICTURES_MS = 12_000
const NO_PICTURES_MS = 3000
/** Of one picture and of all in a mail, in bytes. */
const MAX_PICTURE = 8_000_000
const MAX_PICTURES = 12_000_000
const PICTURE_TYPES = /^image\/(png|jpeg|gif|webp|bmp)$/
/** The core has the same limit. */
const MAX_FILE = 30 * 1024 * 1024
/** A mail that was open already can still show the one before, for a moment. */
const TURN_MS = 1000
/** How long a menu or window of the page may take to come. */
const MENU_MS = 5000
/** How long the toolbar may take to have a command for the mail that opened, before the menu of its row. */
const BAR_MS = 3000
/** A folder that is not in the window to move after this long is not there. */
const NO_FOLDER_MS = 2500
/** Gmail has these on its buttons in every language. */
const GMAIL_ACT = { archive: '7', trash: '10', seen: '1', unread: '2' } as const

type Change = keyof typeof GMAIL_ACT | 'star' | 'unstar'
/** The two folders that a mail can move to without a name for them. */
type MovePlace = 'inbox' | 'junk'
type Several = NonNullable<MailWebJob['keys']>
export type Part = NonNullable<MailWebNear['tab']>
type Mail = NonNullable<MailWebJob['mail']>
type Signature = Pick<
  MailWebJob,
  'signature' | 'picture' | 'formatted' | 'pictures' | 'own_sign' | 'keep_sign'
>
type Formatted = Pick<MailWebJob, 'body' | 'body_pictures'>
type Answer = Signature & Formatted & Pick<MailWebJob, 'reply_all' | 'forward' | 'with' | 'near'>
/**
 * Who put the signature under a mail. text: Atrium, but the page did not take the picture in it.
 * unknown: the page does not show whether it did.
 */
type Signed = 'page' | 'atrium' | 'text' | 'none' | 'unknown'

interface ShownMessage {
  html?: string
  draft?: boolean
  subject: string
  from: string
  date: string
  text: string
}

/** Why a mail does not go out that another try cannot change. */
export class Final extends Error {
  /** `keep`: the draft stays in the page, for the person to go on with. */
  constructor(
    message: string,
    readonly keep = false,
  ) {
    super(message)
  }
}

/** What Atrium did last in the page, so the next job knows where it is. */
export interface JobPage {
  page: MailPage
  /** Nobody will see this page, so it can stay on the last tab it read. */
  helper?: boolean
  at: 'new' | 'inbox' | 'browsing' | 'elsewhere'
  /** Set right before Send is pressed: from then on nobody may say that nothing was sent. */
  pressedSend: boolean
  /** The mail was seen with the sent mail, so the page can go. */
  isOut?: boolean
  /** Looks whether it is there by now, without leaving the page. */
  looksOut?: () => Promise<boolean>
  /** The quick way to write a mail did not work: now each step gets a page of its own. */
  careful?: boolean
  /** A job opened a mail with a press on its row, which stays selected. */
  opened?: boolean
  /** The part of the inbox that was open, when a job went to the other one. */
  part?: Part
  /** Chooses the account of the mailbox when the sign-in only asks for that. */
  pick?: () => Promise<boolean>
  /** Somebody else needs the page now, so reading ends with what there is. */
  stopped?: () => boolean
}

/** Where a mail has to go: the whole key of a folder, or one that every mailbox has. */
type Target = { key: string } | { place: MovePlace }
const target = ({ to, folder }: MailWebJob): Target =>
  to ? { key: to } : { place: folder === 'junk' ? 'junk' : 'inbox' }

const datesOf = (rows: MailRow[]): Map<string, number> =>
  new Map(rows.map(({ key, date }) => [key, date]))

export class MailJob {
  private readonly page: MailPage
  private lang = ''
  /** How long the page may show nothing. */
  private patience = Infinity
  private readonly since = Date.now() - FRESH_MS

  constructor(
    private readonly box: MailWebBox,
    private readonly state: JobPage,
    private readonly until: number,
  ) {
    this.page = state.page
  }

  run(job: MailWebJob): Promise<unknown> {
    switch (job.action) {
      case 'list':
        if ((job.quiet || job.check) && job.path) return this.everything(job.path, job.limit ?? 25)
        return this.list(job.limit ?? 25, job.folder, job.path)
      case 'recent':
        return this.recent(RECENT).then((parts) => ({ parts }))
      case 'warm':
        return this.toInbox()
      case 'folders':
        return this.folders()
      case 'search':
        return this.search(job.text ?? '', job.limit ?? 25, job.folder, job.path)
      case 'read':
        if (job.whole) return this.whole(job.key ?? '', job.near)
        return this.read(job.key ?? '', job.near)
      case 'send':
      case 'draft':
        if (!job.mail) throw new Error('There is no mail to write.')
        if (job.action === 'send') this.patience = PATIENCE_MS
        if (job.key) {
          return this.reply(job.key, job.mail, job.action, job)
        }
        return this.write(job.mail, job.action, job)
      case 'pictures':
        return this.pictures(job.key ?? '', job.near, job.cids)
      case 'file':
        return this.file(job.key ?? '', job.name ?? '', job.near)
      case 'move':
        if (job.keys) return this.moveAll(job.keys, target(job))
        return this.move(job.key ?? '', target(job), job.near)
      default:
        if (job.keys) return this.changeAll(job.keys, job.action)
        return this.change(job.key ?? '', job.action, job.near)
    }
  }

  private by(ms: number): number {
    return Math.min(this.until, Date.now() + ms)
  }

  private go(url: string, at: JobPage['at'] = 'elsewhere'): void {
    this.state.at = at
    this.page.go(url)
  }

  /** Waits until the page shows mail, or says clearly why it does not. */
  private async ready(): Promise<void> {
    let away = 0
    const status = await this.page.poll(async () => {
      this.goOn()
      const facts = await this.page.facts()
      if (!facts) return null
      const { status } = readFacts(this.box, facts)
      this.lang = facts.lang
      if (status === 'ready' || status === 'signed_out') return status
      // Passing by a sign-in page is normal, staying there is not.
      if (status !== 'elsewhere' || this.page.contents.isLoading()) away = 0
      else if (await this.state.pick?.()) away = 0
      else if ((away ||= Date.now()) < Date.now() - 5000) return 'signed_out'
      return null
    }, this.by(this.patience))
    if (status === 'signed_out') {
      throw new Final(`You are signed out of ${this.box.name}. Open it in Atrium and sign in.`)
    }
    if (status) return
    throw new Error(
      this.page.alive
        ? `The page of ${this.box.name} took too long to open. Try again in a moment.`
        : `The page of ${this.box.name} could not be opened. Check your internet connection.`,
    )
  }

  private async rows(): Promise<MailRow[] | null> {
    return this.page.rows(this.lang)
  }

  /** The rows once they stay the same for a moment. */
  private async settledRows(
    accept?: (rows: MailRow[]) => Promise<boolean>,
    empty?: 'inbox' | { key: string },
    until = this.by(this.patience),
  ): Promise<MailRow[]> {
    let emptySince = 0
    let zeroSince = 0
    const rows = await this.page.poll(async () => {
      this.goOn()
      const now = await this.rows()
      if (!now || (accept && !(await accept(now)))) {
        emptySince = zeroSince = 0
        return null
      }
      if (now.length === 0) {
        if ((await this.page.call<boolean>('busy')) !== false) {
          emptySince = zeroSince = 0
          return null
        }
        emptySince ||= Date.now()
        // A zero total is for both tabs. An absent count or zero unread says nothing.
        if (empty && this.page.kind === 'outlook') {
          const facts = await this.page.facts()
          const zero =
            facts &&
            !facts.searching &&
            (empty === 'inbox'
              ? showsInbox(this.box, facts) && inboxTotal(facts) === 0
              : foldersOf(this.box, facts).some(
                  (f) => f.selected && f.key === empty.key && f.total === 0,
                ))
          if (zero) {
            zeroSince ||= Date.now()
            if (Date.now() - zeroSince >= 400) return now
          } else zeroSince = 0
        }
        return Date.now() - emptySince > EMPTY_MS ? now : null
      }
      emptySince = zeroSince = 0
      await wait((await this.page.call<boolean>('busy')) === false ? ROWS_MS : 200)
      this.goOn()
      const next = await this.rows()
      if (!next || next.length !== now.length || next.some((row, i) => row.key !== now[i]?.key))
        return null
      if (accept && !(await accept(next))) return null
      return next
    }, until)
    if (!rows)
      throw new Error(`The list of ${this.box.name} did not appear. Try again in a moment.`)
    return rows
  }

  /** Back in the inbox. From a search or another folder that takes no new page. */
  async toInbox(): Promise<void> {
    if (this.state.at === 'browsing' && this.page.kind === 'outlook') {
      const facts = await this.page.facts()
      const key = facts && inboxKey(facts)
      if (key && (await this.page.call<boolean>('pressFolder', key, 'open'))) {
        const there = await this.page.poll(async () => {
          const now = await this.page.facts()
          return !!now && showsInbox(this.box, now)
        }, this.by(3000))
        if (there) this.state.at = 'inbox'
      }
    }
    if (this.state.at !== 'inbox') {
      this.go(folderUrl(this.box, 'inbox', this.page.url), 'inbox')
      await this.leave()
    }
    await this.ready()
  }

  private async openFolder(folder: MailWebPlace): Promise<MailRow[]> {
    if (folder !== 'inbox') {
      this.go(folderUrl(this.box, folder, this.page.url), 'browsing')
      await this.leave()
      await this.ready()
      const rows = await this.settledRows()
      // Outlook opens the inbox for a folder that it does not have.
      const facts = await this.page.facts()
      if (!facts || showsInbox(this.box, facts)) {
        throw new Error(`The page of ${this.box.name} did not open that folder.`)
      }
      return rows
    }
    await this.toInbox()
    await this.page.call('scroll', this.page.kind, true)
    const rows = await this.settledRows()
    const tabs = await this.tabs()
    return tabs && tabs.selected !== 'focused' ? this.openTab(tabs.focused) : rows
  }

  /** Switch an idle Outlook page to Sent Items. Check both the folder and the address. */
  private async openSent(path: string | undefined, limit: number) {
    const facts = await this.page.facts()
    if (!facts || facts.composing || !showsInbox(this.box, facts) || !inboxKey(facts)) return null
    const sent = sentFolder(facts)
    // The idle page can stop drawing after a few rows. Use it only for a full result.
    if (!sent || (path && sent.key.toLowerCase() !== path.toLowerCase())) return null
    if (sent.total !== undefined && sent.total < limit) return null
    const step = stepTo(facts, sent.key, 'open')
    if (!step || step === 'there') return null
    const address = folderUrl(this.box, 'sent', facts.url)
    this.lang = facts.lang
    await this.page.call('remember', this.page.kind)
    this.goOn()
    if (!(await this.page.call<boolean>('pressFolder', step.press, 'open'))) return null
    this.state.at = 'browsing'
    const selected = async (): Promise<boolean> => {
      this.goOn()
      const current = await this.page.facts()
      if (!current || current.searching || current.url !== address) return false
      const folder = sentFolder(current)
      return !!folder?.selected && folder.key === sent.key
    }
    if (!(await this.page.poll(selected, this.by(1500), 50))) return null
    return selected
  }

  /** Only press an exact conversation that is already in view. Leave scrolling to the hidden page. */
  async readSentHere(key: string, path?: string): Promise<MailWebWhole | null> {
    const selected = await this.openSent(path, 1)
    if (!selected) return null
    const rows = await this.page.poll(
      async () => {
        this.goOn()
        if (!(await this.page.call<boolean>('replaced', this.page.kind))) return null
        return this.rows()
      },
      this.by(500),
      TALK_STEP_MS,
    )
    const row = rows?.find((r) => r.key === key)
    if (!row || !(await selected())) return null
    return this.wholeOfRow(row)
  }

  /** List Sent Items on an idle Outlook page, without loading Outlook again. */
  async sentHere(
    limit: number,
    path?: string,
  ): Promise<{ messages: MailRow[]; complete: false } | null> {
    if (this.state.helper && this.page.alive) this.page.contents.setFrameRate(SCROLL_FPS)
    const selected = await this.openSent(path, limit)
    if (!selected) return null
    const rows = await this.settledRows(
      async (now) =>
        (await selected()) &&
        (!now.length || !!(await this.page.call<boolean>('replaced', this.page.kind))),
      undefined,
      this.by(SENT_PAGE_MS),
    )
    const list = await this.sentFromTop(rows, limit)
    return list && (await selected()) ? list : null
  }

  /** Outlook shows recipients here. Do not mix in senders from the data behind the page. */
  private async sentFromTop(
    rows: MailRow[],
    limit: number,
  ): Promise<{ messages: MailRow[]; complete: false } | null> {
    if (!(await this.page.call<boolean>('atTop', this.page.kind))) return null
    const { rows: shown } = await this.collect(
      rows,
      (found) => found.size >= limit,
      this.by(SENT_PAGE_MS),
      0,
      'sent',
    )
    await this.page.call('scroll', this.page.kind, true)
    if (shown.length < limit) return null
    // A full page says nothing about older mail in the archive.
    return { messages: shown.slice(0, limit), complete: false }
  }

  /** All folders, also those inside others. What was closed is closed again afterwards. */
  private async folders(): Promise<{ folders: MailWebFolder[] }> {
    await this.toInbox()
    const { folders, opened } = await openAll(this.page, this.box, this.by(TREE_MS))
    this.goOn()
    if (folders.length === 0) {
      throw new Error(
        `The page of ${this.box.name} did not show its folders. Try again in a moment.`,
      )
    }
    for (const key of opened.reverse()) await toFolder(this.page, key, 'collapse', this.by(1500))
    return { folders }
  }

  /** The folder that is meant, which may be inside one that is closed. */
  private async folderNamed(asked: string): Promise<string> {
    const facts = await this.page.facts()
    const known = facts ? foldersOf(this.box, facts) : []
    // A name can be there more than once, and then the others may still be hidden.
    const exact = known.find((f) => f.key.toLowerCase() === asked.toLowerCase())
    if (exact) return exact.key
    const { folders } = await openAll(this.page, this.box, this.by(TREE_MS))
    const found = foldersNamed(folders, asked)
    if (found.length === 1) return found[0]!.key
    if (found.length === 0) throw new Error(`There is no folder “${asked}” in ${this.box.name}.`)
    const which = found.slice(0, 5).map((f) => f.key)
    throw new Error(`${this.box.name} has several folders “${asked}”: ${which.join('; ')}.`)
  }

  /** Any folder of the mailbox, by its key or its name. */
  private async openPath(asked: string): Promise<MailRow[]> {
    await this.toInbox()
    if (this.page.kind === 'gmail') {
      throw new Error('In Gmail on the web only the standard folders can be opened from here.')
    }
    const key = await this.folderNamed(asked)
    const selected = async (): Promise<boolean> => {
      const facts = await this.page.facts()
      return !!facts && foldersOf(this.box, facts).some((f) => f.key === key && f.selected)
    }
    if (await selected()) return this.settledRows(undefined, { key })
    await this.page.call('remember', this.page.kind)
    this.state.at = 'browsing'
    await toFolder(this.page, key, 'open', this.by(FIND_MS))
    if (!(await this.page.poll(selected, this.by(FIND_MS)))) {
      throw new Error(`The page of ${this.box.name} did not open that folder.`)
    }
    return this.settledRows(
      async (now) => {
        return now.length === 0 || !!(await this.page.call<boolean>('renewed', this.page.kind))
      },
      { key },
    )
  }

  private async tabs(): Promise<ReturnType<typeof inboxTabs>> {
    const facts = await this.page.facts()
    return facts && inboxTabs(facts)
  }

  /**
   * Another part of the inbox. Its rows come a moment after it is selected, and until then the page can
   * draw those of the part before again. `before` is what was seen of that.
   */
  private async openTab(
    name: string,
    before: readonly Pick<MailRow, 'key'>[] = [],
  ): Promise<MailRow[]> {
    const old = new Set([...before, ...((await this.rows()) ?? [])].map((row) => row.key))
    const from = Date.now()
    await this.page.call('remember', this.page.kind)
    if (!(await this.page.call<boolean>('pressTab', name))) {
      throw new Error(`The list of ${this.box.name} did not appear. Try again in a moment.`)
    }
    return this.settledRows(async (now) => {
      // A mail is in one part only. When it went to the other meanwhile, new rows are enough.
      if (Date.now() - from < TAB_MS && now.some((row) => old.has(row.key))) return false
      return now.length === 0 || !!(await this.page.call<boolean>('renewed', this.page.kind))
    })
  }

  /** Shows one part of the inbox, when it has two and the other one is open. */
  async toPart(part: Part | undefined): Promise<void> {
    const tabs = part && (await this.tabs())
    if (!tabs || !tabs.selected || tabs.selected === part) return
    this.state.part ??= tabs.selected
    await this.openTab(tabs[part])
  }

  /** All mail in a folder for the archive, as far as there is time. */
  private async everything(
    path: string,
    limit: number,
  ): Promise<{ messages: MailRow[]; complete: boolean }> {
    const opened = await this.openPath(path)
    const facts = await this.page.facts()
    const left = (): number => this.until - Date.now() - 1000
    if (facts && showsInbox(this.box, facts) && inboxTabs(facts)) {
      const parts = await this.recent(limit, left() / 2, endOf())
      const messages = parts.flatMap((part) => part.messages as MailRow[])
      return { messages, complete: parts.every((part) => part.complete) }
    }
    const moved = await this.page.call<boolean>('scroll', this.page.kind, true)
    const total = facts ? foldersOf(this.box, facts).find((f) => f.selected)?.total : undefined
    const until = this.by(left())
    const enough = (found: number): boolean => found >= Math.min(limit, total ?? limit)
    const first = moved === false ? opened : await this.settledRows()
    const { rows, all } = await this.collect(
      first,
      (found) => enough(found.size),
      until,
      endOf(total),
    )
    const ended = Date.now() < until && !this.state.stopped?.() && rows.length < limit
    const complete =
      all === null
        ? ended && (enough(rows.length) || (await this.page.call<boolean>('busy')) === false)
        : all && rows.length <= limit
    return { messages: rows.slice(0, limit), complete }
  }

  private async total(): Promise<number | undefined> {
    const facts = await this.page.facts()
    return facts ? inboxTotal(facts) : undefined
  }

  /** The newest mail in the inbox, for each part of it. */
  async recent(
    limit: number,
    ms = FIND_MS,
    patience?: number,
  ): Promise<Omit<MailWebRecent, 'id'>[]> {
    const part = async (
      tab: MailWebRecent['tab'],
      first: MailRow[],
    ): Promise<Omit<MailWebRecent, 'id'>> => {
      const until = this.by(ms)
      const { rows, all } = await this.collect(
        first,
        (found) => found.size >= limit,
        until,
        patience,
      )
      // A page that is slow or still busy may have more than it showed.
      const ended = rows.length < limit && Date.now() < until && !this.state.stopped?.()
      const complete =
        all === null
          ? ended && (await this.page.call<boolean>('busy')) === false
          : all && rows.length <= limit
      await this.page.call('scroll', this.page.kind, true)
      return { tab, complete, messages: rows.slice(0, limit) }
    }
    await this.toInbox()
    await this.page.call('scroll', this.page.kind, true)
    const first = await this.settledRows(undefined, 'inbox')
    const facts = await this.page.facts()
    const tabs = facts && inboxTabs(facts)
    const total = facts && inboxTotal(facts)
    if (first.length === 0 && facts && showsInbox(this.box, facts) && total === 0) {
      const empty = (tab: MailWebRecent['tab']) => ({ tab, complete: true, messages: [] })
      return tabs ? [empty('focused'), empty('other')] : [empty('')]
    }
    // Nothing to scroll for when every item in an unsplit inbox is already on screen.
    if (
      !tabs &&
      facts &&
      this.page.kind === 'outlook' &&
      first.length < limit &&
      first.length === total &&
      showsInbox(this.box, facts) &&
      (await this.page.call<boolean>('busy')) === false
    ) {
      return [{ tab: '', complete: true, messages: first }]
    }
    // A page that does not draw looks empty, and still says how much mail there is.
    const believed = async (parts: Omit<MailWebRecent, 'id'>[]): Promise<typeof parts> => {
      const empty = parts.every(({ messages }) => messages.length === 0)
      if (!empty || !total || !(await this.total())) return parts
      throw new Error(`The list of ${this.box.name} did not appear. Try again in a moment.`)
    }
    if (!tabs) return believed([await part('', first)])
    // Start where Outlook is. Only a person's page needs to go back to Focused.
    const start = tabs.selected || 'focused'
    const next = start === 'focused' ? 'other' : 'focused'
    const initial = await part(
      start,
      tabs.selected ? first : await this.openTab(tabs.focused, first),
    )
    const second = await part(next, await this.openTab(tabs[next], initial.messages))
    if (!this.state.helper && next === 'other') {
      await this.openTab(tabs.focused, second.messages)
    }
    return believed(start === 'focused' ? [initial, second] : [second, initial])
  }

  /** Waits until the page of before is gone, so nothing is read from it. */
  private async leave(): Promise<void> {
    await wait(100)
    if (this.page.kind === 'gmail') await wait(300)
    else await this.page.poll(async () => !this.page.contents.isLoadingMainFrame(), this.until)
  }

  /**
   * Long lists only have the rows that are in view, so scroll until there are enough. With patience
   * it is only the end when nothing new came for so many ms.
   *
   * When it is known which list Outlook loaded, that also gives the rows out of view, and how many
   * there are: `all` says whether these are all of them. null is when only the page could tell.
   * To press a row or read the recipients of sent mail, use only rows actually in view.
   */
  private async collect(
    first: MailRow[],
    enough: (rows: Map<string, MailRow>) => boolean,
    until: number,
    patience = 0,
    source: 'list' | 'visible' | 'sent' = 'list',
  ): Promise<{ rows: MailRow[]; all: boolean | null }> {
    const found = new Map<string, MailRow>()
    let total: number | null = null
    const add = (shown: MailRow[]): void => {
      const list = source === 'list' ? this.page.data.listOf(shown, this.since) : null
      if (list) ({ total } = list)
      for (const row of [...shown, ...(list?.rows ?? [])]) {
        if (!found.has(row.key)) found.set(row.key, row)
      }
    }
    add(first)
    let stuck = 0
    let newest = Date.now()
    const ended = (): boolean => {
      if (total !== null)
        return found.size >= total || Date.now() - newest > Math.max(patience, MORE_MS)
      return patience ? stuck > 0 && Date.now() - newest > patience : stuck >= 3
    }
    if (this.state.helper && this.page.alive && !enough(found) && !ended()) {
      this.page.contents.setFrameRate(SCROLL_FPS)
    }
    while (!enough(found) && !ended() && Date.now() < until && !this.state.stopped?.()) {
      const { kind } = this.page
      const moved =
        total === null
          ? await this.page.call<boolean>('scroll', kind, false)
          : await this.page.call<boolean>('toEnd', kind)
      const patient = total !== null || patience > 1000
      if (!moved && patient && stuck > 0) await this.page.call('nudge', kind)
      // A hidden page can reach the last loaded row before Outlook adds the next batch.
      if (!moved && source === 'sent' && !this.state.helper) break
      if (!moved) await wait(source === 'sent' ? 150 : 400)
      else if (total !== null) await wait(200)
      const size = found.size
      const next = (await this.rows()) ?? []
      // We scroll less than one screen. A gap means Outlook skipped rows. Retry on a fresh page.
      if (source === 'sent' && !next.some((row) => found.has(row.key))) break
      add(next)
      stuck = found.size > size ? 0 : stuck + 1
      if (stuck === 0) newest = Date.now()
    }
    return { rows: [...found.values()], all: total === null ? null : found.size >= total }
  }

  private async upTo(first: MailRow[], limit: number): Promise<{ messages: MailRow[] }> {
    // A settled empty list has no row to scroll from.
    if (!first.length) return { messages: [] }
    const { rows } = await this.collect(first, (found) => found.size >= limit, this.by(FIND_MS))
    await this.page.call('scroll', this.page.kind, true)
    return { messages: rows.slice(0, limit) }
  }

  /** A hidden page can still be in the folder we just listed. Always start at its top. */
  private async resumeFolder(folder?: MailWebPlace, path?: string): Promise<MailRow[] | null> {
    if (!this.state.helper || this.state.at !== 'browsing' || this.page.kind !== 'outlook')
      return null
    if (!path && folder !== 'sent') return null
    const facts = await this.page.facts()
    if (!facts || facts.composing || facts.searching || showsInbox(this.box, facts)) return null
    if (folder === 'sent' && (!sentFolder(facts)?.selected || !atSentItems(this.box, facts.url)))
      return null
    if (path) {
      if (
        !foldersOf(this.box, facts).some(
          (f) => f.selected && f.key.toLowerCase() === path.toLowerCase(),
        )
      )
        return null
    }
    this.lang = facts.lang
    await this.page.call('scroll', this.page.kind, true)
    const rows = await this.rows()
    if (!rows?.length || !(await this.page.call<boolean>('atTop', this.page.kind))) return null
    return rows
  }

  private async list(
    limit: number,
    folder?: MailWebPlace,
    path?: string,
  ): Promise<{ messages: MailRow[] }> {
    if (
      this.state.helper &&
      this.page.kind === 'outlook' &&
      this.box.provider !== 'owa' &&
      inSentItems({ action: 'list', folder, path })
    ) {
      // Only a complete screenful counts. Otherwise fall through to a fresh folder.
      if (this.state.at === 'inbox') {
        const shown = await this.sentHere(limit, path).catch(() => null)
        if (shown) return shown
      } else {
        const rows = await this.resumeFolder('sent', path)
        if (rows && (await this.page.call<boolean>('busy')) === false) {
          const shown = await this.sentFromTop(rows, limit)
          if (shown) return shown
        }
      }
    }
    if (path) return this.upTo(await this.openPath(path), limit)
    if (folder && folder !== 'inbox') return this.upTo(await this.openFolder(folder), limit)
    const parts = await this.recent(limit)
    const messages = parts.flatMap((part) => part.messages as MailRow[])
    // Two parts become one list, unless a time in it could not be read.
    if (parts.length > 1 && messages.every((m) => m.date)) messages.sort((a, b) => b.date - a.date)
    return { messages: messages.slice(0, limit) }
  }

  private async search(
    text: string,
    limit: number,
    folder?: MailWebPlace,
    path?: string,
  ): Promise<{ messages: MailRow[] }> {
    return this.upTo(await this.find(text, folder, path), limit)
  }

  /** The first results. A search goes through all folders, unless it has to stay in one. */
  private async find(text: string, folder?: MailWebPlace, path?: string): Promise<MailRow[]> {
    if (this.page.kind === 'gmail' && !path) {
      if (this.state.at === 'new') await this.toInbox()
      await this.page.call('remember', 'gmail')
      this.go(gmailSearchUrl(this.box, text, this.page.url, folder))
      await this.leave()
      await this.ready()
      return this.settledRows()
    }
    // Outlook searches in the folder that is open, and from the inbox in all of them.
    if (path) await this.openPath(path)
    else if (folder && folder !== 'inbox') await this.openFolder(folder)
    else await this.toInbox()
    this.state.at = 'browsing'
    await this.startSearch(text)
    const rows = await this.results()
    if (rows.length > 0 || folder || path) return rows
    const wider = await this.page.call<boolean>('button', COMMANDS.everywhere)
    return wider ? this.results() : rows
  }

  private goOn(): void {
    if (this.state.stopped?.()) throw new Error('Somebody else needs this page now.')
  }

  /** The field does nothing for a while after the page opens, so press Enter until it searches. */
  private async startSearch(text: string): Promise<void> {
    const from = Date.now()
    let field = false
    const started = await this.page.poll(async () => {
      this.goOn()
      if (!(await this.page.call<boolean>('search', this.page.kind, text))) return false
      field = true
      return this.page.poll(
        async () => {
          if ((await this.page.call<boolean>('inFolder')) === false) return true
          // A page that does not show it this way: then only by what is in the list.
          return Date.now() - from > 4000 && this.page.call<boolean>('replaced', this.page.kind)
        },
        this.by(800),
        TALK_STEP_MS,
      )
    }, this.by(SEARCH_MS))
    if (started) return
    throw new Error(
      field
        ? `The page of ${this.box.name} did not start to search. Try again in a moment.`
        : `Atrium did not find where to search in the page of ${this.box.name}.`,
    )
  }

  /** What a search found. Nothing only counts when the page is done, never because it is slow. */
  private async results(): Promise<MailRow[]> {
    let before = ''
    let emptySince = 0
    const rows = await this.page.poll(async () => {
      this.goOn()
      const now = await this.rows()
      if (!now) return null
      if (now.length === 0) {
        before = ''
        if ((await this.page.call<boolean>('waiting')) !== false) emptySince = 0
        else emptySince ||= Date.now()
        return emptySince && Date.now() - emptySince > NONE_MS ? now : null
      }
      emptySince = 0
      // Rows of before must never pass for results.
      if (!(await this.page.call<boolean>('renewed', this.page.kind))) return null
      const keys = now.map((row) => row.key).join()
      const same = keys === before
      before = keys
      return same ? now : null
    }, this.by(SEARCH_MS))
    if (rows) return rows
    throw new Error(`The page of ${this.box.name} took too long to search. Try again in a moment.`)
  }

  /** Finds a message in what the page shows, then where it was seen, and else in the inbox. */
  private async locate(
    key: string,
    near?: MailWebJob['near'],
    resume = false,
  ): Promise<MailRow | null> {
    if (this.state.at !== 'new') {
      const here = (await this.rows())?.find((row) => row.key === key)
      if (here) return here
    }
    const look = async (first: MailRow[], ms = FIND_MS): Promise<MailRow | null> => {
      const until = this.by(ms)
      const { rows } = await this.collect(first, (found) => found.has(key), until, 0, 'visible')
      return rows.find((row) => row.key === key) ?? null
    }
    if (resume && near && !near.text) {
      const rows = await this.resumeFolder(near.folder, near.path)
      const match = rows && (await look(rows, SENT_PAGE_MS))
      if (match) return match
    }
    let found: MailRow | null
    if (near?.text) found = await look(await this.find(near.text, near.folder, near.path))
    else if (near?.path) found = await look(await this.openPath(near.path))
    else if (near?.folder && near.folder !== 'inbox') {
      found = await look(await this.openFolder(near.folder))
    } else {
      const rows = await this.openFolder('inbox')
      const tabs = await this.tabs()
      // Going through one part of a long inbox takes seconds, so first the part where it was.
      if (tabs && near?.tab === 'other') {
        found = await look(await this.openTab(tabs.other, rows))
        found ??= await look(await this.openTab(tabs.focused))
      } else {
        found = await look(rows)
        if (!found && tabs) found = await look(await this.openTab(tabs.other, rows))
      }
    }
    // It may have been moved since.
    return found || !near?.subject ? found : look(await this.find(near.subject))
  }

  private notFound(): Error {
    return new Error(`That mail is not in ${this.box.name} any more. List or search again.`)
  }

  /** Opens a mail for the person who looks at the page. False when it is not where it was. */
  async show(key: string, near: MailWebJob['near']): Promise<boolean> {
    const row = await this.locate(key, near)
    return !!row && !!(await this.page.call<boolean>('open', this.page.kind, key))
  }

  /** Opens a mail for the person who looks at the page, and starts an answer to it. */
  async answer(key: string, near: MailWebJob['near'], how: MailWebAnswer): Promise<boolean> {
    const { kind } = this.page
    if (kind === 'gmail') await this.openByAddress(key)
    const open = await this.page.call<{ here: boolean }>('message', kind, key)
    const press = kind !== 'gmail' && !open?.here
    if (press) {
      if (!(await this.locate(key, near))) return false
      await this.pressRow(key)
    }
    // Never the mail that was open before: the answer would go to somebody else.
    await this.message(key, press)
    this.goOn()
    // A draft opens to write in, and then there is nothing to answer.
    if ((await this.page.call<ComposeFacts>('compose'))?.open !== false) return false
    const start = (pattern: string): Promise<boolean | null> =>
      this.page.poll(async () => {
        this.goOn()
        return this.page.call<boolean>('button', pattern)
      }, this.by(4000))
    if (await start(COMMANDS[how])) return true
    // A mail to one person can have no button to answer everybody.
    return how === 'replyAll' && !!(await start(COMMANDS.reply))
  }

  private async pressRow(key: string): Promise<void> {
    this.state.opened = true
    await this.page.call('remember', this.page.kind)
    this.goOn()
    await this.page.call('open', this.page.kind, key)
  }

  /**
   * A whole conversation, as Outlook loads it for its page: then nothing has to be drawn first. The
   * page itself is what is left for another web mail, or when Outlook gives it another way.
   */
  private async whole(key: string, near?: MailWebJob['near']): Promise<MailWebWhole> {
    if (this.page.kind === 'gmail') {
      await this.openByAddress(key)
      return this.shownWhole(key, null, await this.message(key, false))
    }
    const row = await this.locate(key, near, true)
    if (!row) throw this.notFound()
    return this.wholeOfRow(row)
  }

  /** The same, only from what the page has now. null when the mail is not there. */
  async wholeHere(key: string, part?: Part): Promise<MailWebWhole | null> {
    this.lang = (await this.page.facts())?.lang ?? ''
    const inView = async (): Promise<MailRow | undefined> =>
      (await this.rows())?.find((r) => r.key === key)
    const row = await inView()
    if (row) return this.wholeOfRow(row)
    // Below the rows in view the list still says when its newest mail came.
    const talk = await this.page.talk(key)
    if (talk && isWhole(talk, this.page.data.dateOf(key))) return wholeOf('', talk.parts)
    await this.toPart(part)
    const there = await inView()
    return there ? this.wholeOfRow(there) : null
  }

  private async wholeOfRow(row: MailRow): Promise<MailWebWhole> {
    const { key, subject, date } = row
    const known = await this.page.talk(key)
    if (known && isWhole(known, date)) return wholeOf(subject, known.parts)
    this.goOn()
    const open = await this.page.call<{ here: boolean; fresh: boolean }>(
      'message',
      this.page.kind,
      key,
    )
    const shows = !!open?.here && open.fresh
    if (!shows) await this.pressRow(key)
    const fresh = !shows && !open?.here
    const fromPage = shows || !this.page.data.works
    const until = this.by(fromPage ? TALK_MS / 5 : TALK_MS)
    // Without list data Outlook may only give us the reading pane. Watch for the new body
    // instead of waiting for the whole timeout, but prefer a conversation if one came too.
    if (!this.page.data.works && !known) {
      const shown = await this.page.call<ShownMessage>('waitMessage', this.page.kind, key, subject)
      this.goOn()
      if (shown) {
        const talk = await this.page.talk(key)
        if (!talk) return this.shownWhole(key, row, shown)
        if (isWhole(talk, date)) return wholeOf(subject, talk.parts)
      }
    }
    let late = known
    const talk = await this.page.poll(
      async () => {
        this.goOn()
        const next = await this.page.talk(key, late?.at ?? 0)
        if (next) late = next
        return next && isWhole(next, date) ? next : null
      },
      until,
      TALK_STEP_MS,
    )
    if (talk) return wholeOf(subject, talk.parts)
    // It came just now, so its date only looks older than what the row says.
    if (late && late !== known && isWhole(late, 0)) return wholeOf(subject, late.parts)
    return this.shownWhole(key, row, await this.message(key, fresh))
  }

  /** The mail that is open, as one part, from the page itself. */
  private async shownWhole(
    key: string,
    row: MailRow | null,
    message: ShownMessage,
  ): Promise<MailWebWhole> {
    const page =
      message.html !== undefined
        ? message
        : await this.page.call<{ html: string; draft: boolean }>('html', this.page.kind)
    const from = row?.from ?? message.from
    const email = /<([^<>]*)>$/.exec(from)?.[1] ?? (/^\S+@\S+$/.test(from) ? from : '')
    const subject = row?.subject || message.subject
    const part: MailWebPart = {
      ...{ id: key, from: parsePerson({ name: from.replace(/\s*<[^<>]*>$/, ''), email }) },
      ...{
        to: [],
        cc: [],
        date: row?.date ?? parseMailDate(message.date, this.lang, Date.now()),
        subject,
      },
      snippet: row?.snippet || tidy(message.text).slice(0, 200),
      ...{ html: page?.html ?? '', text: message.text, draft: page?.draft === true },
      ...{ unread: row?.unread ?? false, files: [] },
    }
    return wholeOf(subject, [part])
  }

  private noFiles(): Error {
    return new Error(`The page of ${this.box.name} cannot give this. Open the mail there.`)
  }

  /** Makes the page show a mail, of which the text does not matter. */
  private async bring(key: string): Promise<void> {
    const look = (): Promise<{ here: boolean; fresh: boolean } | null> =>
      this.page.call('message', this.page.kind, key)
    const was = await look()
    if (was?.here && was.fresh) return
    await this.pressRow(key)
    const from = Date.now()
    const there = await this.page.poll(async () => {
      const now = await look()
      // The mail that was open already stays as it is.
      return !!now?.here && (now.fresh || (!!was?.here && Date.now() - from > TURN_MS))
    }, this.by(FIND_MS))
    if (!there) throw new Error(`${this.box.name} did not show that mail. List or search again.`)
  }

  private async bringNear(key: string, near?: MailWebJob['near']): Promise<void> {
    if (this.page.kind === 'gmail') throw this.noFiles()
    if (!(await this.locate(key, near))) throw this.notFound()
    await this.bring(key)
  }

  /**
   * Works on a mail that is in the list the page has now. null when it is not, or when somebody
   * comes to look at the page: then the hidden one does it.
   */
  private async onHere<T>(
    key: string,
    part: Part | undefined,
    task: () => Promise<T>,
  ): Promise<T | null> {
    try {
      this.lang = (await this.page.facts())?.lang ?? ''
      const inView = async (): Promise<boolean> =>
        !!(await this.rows())?.some((row) => row.key === key)
      if (!(await inView())) {
        await this.toPart(part)
        if (!(await inView())) return null
      }
      await this.bring(key)
    } catch {
      return null
    }
    try {
      return await task()
    } catch (error) {
      if (this.state.stopped?.()) return null
      throw error
    }
  }

  /** The pictures inside a mail. Those that the page does not get in time are left out. */
  private async pictures(
    key: string,
    near?: MailWebJob['near'],
    cids?: string[],
  ): Promise<{ pictures: MailWebPicture[] }> {
    // The helper often still shows the message whose text it just returned.
    if (this.page.kind === 'gmail') throw this.noFiles()
    const open = await this.page.call<{ selected: boolean; fresh: boolean }>(
      'message',
      this.page.kind,
      key,
    )
    if (!open?.selected || !open.fresh) await this.bringNear(key, near)
    return this.shownPictures(cids)
  }

  picturesHere(
    key: string,
    part?: Part,
    cids?: string[],
  ): Promise<{ pictures: MailWebPicture[] } | null> {
    return this.onHere(key, part, () => this.shownPictures(cids))
  }

  private async shownPictures(cids: string[] = []): Promise<{ pictures: MailWebPicture[] }> {
    const { kind } = this.page
    const from = Date.now()
    const ids = [...new Set(cids.map((cid) => cid.toLowerCase()))]
    const wanted = JSON.stringify(ids)
    let seen: { cid: string; ready: boolean }[] = []
    await this.page.poll(
      async () => {
        this.goOn()
        seen = (await this.page.call<typeof seen>('pictures', kind, wanted)) ?? seen
        if (seen.length === 0) return Date.now() - from > NO_PICTURES_MS
        if (seen.length < ids.length && Date.now() - from < NO_PICTURES_MS) return false
        return seen.every((picture) => picture.ready)
      },
      this.by(PICTURES_MS),
      75,
    )
    const pictures: MailWebPicture[] = []
    let left = MAX_PICTURES
    for (const { cid, ready } of seen) {
      if (!ready || left <= 0) continue
      const max = String(Math.min(left, MAX_PICTURE))
      const got = await this.page.call<{ type: string; data: string }>('picture', kind, cid, max)
      if (!got?.data || !PICTURE_TYPES.test(got.type)) continue
      left -= (got.data.length * 3) / 4
      pictures.push({ cid, ...got })
    }
    return { pictures }
  }

  /** A file of a mail, by its name. */
  private async file(key: string, name: string, near?: MailWebJob['near']): Promise<MailWebFile> {
    await this.bringNear(key, near)
    return this.shownFile(name)
  }

  fileHere(key: string, name: string, part?: Part): Promise<MailWebFile | null> {
    return this.onHere(key, part, () => this.shownFile(name))
  }

  private async shownFile(name: string): Promise<MailWebFile> {
    const { kind } = this.page
    const count = await this.page.poll(async () => {
      this.goOn()
      return this.page.call<number>('fileMenu', kind, name)
    }, this.by(MENU_MS))
    if (!count) {
      throw new Error(`The page of ${this.box.name} does not show that file. Open the mail there.`)
    }
    if (count > 1) {
      throw new Error(`That mail has several files with this name. Open it in ${this.box.name}.`)
    }
    const expected = await expectFile(this.page.contents, MAX_FILE)
    try {
      const pressed = await this.page.poll(
        () => this.page.call<boolean>('menuCommand', COMMANDS.download),
        this.by(MENU_MS),
      )
      if (!pressed) {
        await this.page.call('escape')
        throw new Error(`Atrium did not find how to download in the page of ${this.box.name}.`)
      }
      const late = wait(Math.max(0, this.until - Date.now())).then(() => null)
      const file = await Promise.race([expected.file, late])
      if (!file) throw new Error(`The page of ${this.box.name} took too long to give this file.`)
      return { name, type: file.type, data: file.data.toString('base64') }
    } finally {
      await expected.stop()
    }
  }

  /** Opens a mail with a press on its row, and gives its text. */
  private async openRow(key: string): Promise<{ subject: string; text: string }> {
    const open = await this.page.call<{ here: boolean; fresh: boolean }>(
      'message',
      this.page.kind,
      key,
    )
    // After a mail went away the next one is selected, while the page can still show the old one.
    const shows = !!open?.here && open.fresh
    if (!shows) await this.pressRow(key)
    return this.message(key, !shows)
  }

  private async read(key: string, near?: MailWebJob['near']): Promise<unknown> {
    // Gmail has an address for every mail. Elsewhere a press on the row is what surely works.
    const row = this.page.kind === 'gmail' ? null : await this.locate(key, near)
    if (row) {
      const message = await this.openRow(key)
      return {
        subject: message.subject || row.subject,
        from: row.from,
        date_text: row.date_text,
        text: message.text,
      }
    }
    await this.openByAddress(key)
    const { subject, from, date, text } = await this.message(key, false)
    return { subject, from, date_text: date, text }
  }

  private async openByAddress(key: string): Promise<void> {
    const url = messageUrl(this.box, key, this.page.url)
    if (!url) throw this.notFound()
    this.go(url)
    await this.leave()
    await this.ready()
  }

  private async message(key: string, fresh: boolean): Promise<ShownMessage> {
    let before = ''
    const message = await this.page.poll(async () => {
      const now = await this.page.call<ShownMessage & { here: boolean; fresh: boolean }>(
        'message',
        this.page.kind,
        key,
      )
      if (!now?.here || !now.text || (fresh && !now.fresh)) return null
      const same = now.text === before
      before = now.text
      return same ? now : null
    }, this.by(FIND_MS))
    if (!message) throw new Error(`${this.box.name} did not show that mail. List or search again.`)
    return message
  }

  private async change(
    key: string,
    change: Change,
    near?: MailWebJob['near'],
  ): Promise<{ done: true }> {
    if (this.page.kind === 'gmail') return this.changeInGmail(key, change)
    // A draft that is open does not go away: it opens or saves itself again. So close it first.
    if ((await this.page.call<ComposeFacts>('compose'))?.open) this.state.at = 'new'
    const row = await this.locate(key, near)
    if (!row) throw this.notFound()
    if (this.isSo(row, change)) return { done: true }
    const done = (): Promise<boolean> => this.did(key, change)
    // A flag has its button on the row. Opening the mail for it could mark it as read.
    const pressed =
      change === 'star' || change === 'unstar'
        ? await this.page.poll(() => this.pressOn(key, change), this.by(3000))
        : await this.pressCommand(key, change, done)
    if (!pressed) {
      throw new Error(`Atrium did not find the button for this in the page of ${this.box.name}.`)
    }
    return this.confirm(done)
  }

  private moveAll(keys: Several, to: Target): Promise<MailWebChanged> {
    return this.several(
      keys,
      async (left) => (await this.nextOf(left)) ?? left[0],
      ({ key, near }) => this.move(key, to, near),
    )
  }

  /**
   * Moves a mail to a folder, by its whole key, or to the inbox or junk. It goes through the
   * window of the page that shows all folders, and only on when exactly that folder is chosen.
   */
  private async move(key: string, to: Target, near?: MailWebJob['near']): Promise<{ done: true }> {
    const { kind } = this.page
    if (kind === 'gmail')
      throw new Error('In Gmail on the web Atrium cannot move mail to a folder.')
    if ((await this.page.call<ComposeFacts>('compose'))?.open) this.state.at = 'new'
    if (!(await this.locate(key, near))) throw this.notFound()
    const folder = 'key' in to ? to.key : await this.nameOf(to.place)
    if (!folder) throw new Error(`Atrium did not find that folder in ${this.box.name}.`)
    const noButton = new Error(
      `Atrium did not find how to move a mail in the page of ${this.box.name}.`,
    )
    // The button works for the mail that is selected.
    await this.pressRow(key)
    const menu = (): Promise<boolean | null> =>
      this.page.call<boolean>('command', kind, key, COMMANDS.moveTo)
    const fromRow = (pattern: string): Promise<boolean | null> =>
      this.page.poll(() => this.page.call<boolean>('menuCommand', pattern), this.by(MENU_MS))
    let pressed: boolean | null = await this.page.poll(menu, await this.barUntil())
    if (!pressed) {
      await this.page.call('menu', kind, key)
      pressed = await fromRow(COMMANDS.moveTo)
    }
    if (!pressed || !(await fromRow(COMMANDS.otherFolder))) {
      await this.page.call('escape')
      throw noButton
    }
    try {
      if ((await this.choose(folder)) === 'here') {
        await this.page.call('moveButton', COMMANDS.cancel)
        return { done: true }
      }
    } catch (error) {
      await this.page.call('moveButton', COMMANDS.cancel)
      throw error
    }
    // What a search found stays in the list. Then only the name of its folder changes there.
    const name = folder.split(INSIDE).at(-1)!
    const says = (): Promise<boolean | null> => this.page.call<boolean>('rowSays', kind, key, name)
    const isNew = (await this.isSearching()) && (await says()) === false
    await this.page.call('remember', kind)
    if (!(await this.page.call<boolean>('moveButton', COMMANDS.moveNow))) {
      await this.page.call('moveButton', COMMANDS.cancel)
      throw noButton
    }
    return this.confirm(async () => {
      const rows = await this.rows()
      if (rows && !rows.some((row) => row.key === key)) return true
      return isNew && !!(await says())
    })
  }

  private async isSearching(): Promise<boolean> {
    return !!(await this.page.facts())?.searching
  }

  /** While Outlook searches, its toolbar is about the search and has nothing for a mail. */
  private async barUntil(): Promise<number> {
    return (await this.isSearching()) ? Date.now() : this.by(BAR_MS)
  }

  /** What the page calls one of its own folders. */
  private async nameOf(place: MovePlace): Promise<string> {
    const facts = await this.page.facts()
    if (!facts) return ''
    if (place === 'inbox') return inboxName(facts)
    return foldersOf(this.box, facts).find((folder) => folder.role === place)?.key ?? ''
  }

  /** Chooses a folder in the window that asks for one. here: the mail is in it already. */
  private async choose(folder: string): Promise<'chosen' | 'here'> {
    type Dialog = { ready: boolean; rows: (MoveRow & { current: boolean })[] }
    const look = (): Promise<Dialog | null> =>
      this.page.call<Dialog>('moveDialog', COMMANDS.moveNow)
    const unsure = new Error(
      `Atrium could not choose the folder “${folder}” for sure in the page of ${this.box.name}. Nothing was moved.`,
    )
    let missing = 0
    let last = { row: -1, at: 0 }
    const step = await this.page.poll(async () => {
      this.goOn()
      const now = await look()
      if (!now) return null
      const next = moveStep(now.rows, folder)
      if (next === 'here') return next
      if (!next) {
        missing ||= Date.now()
        return Date.now() - missing > NO_FOLDER_MS ? 'missing' : null
      }
      missing = 0
      if (next.how === 'choose') return { ...next, title: now.rows[next.row]!.title, now }
      if (last.row === next.row && Date.now() - last.at < NO_FOLDER_MS) return null
      last = { row: next.row, at: Date.now() }
      await this.page.call('moveRow', String(next.row), now.rows[next.row]!.title, 'expand')
      return null
    }, this.by(FIND_MS))
    if (step === 'here') return step
    if (step === 'missing') {
      throw new Error(`There is no folder “${folder}” in ${this.box.name}. Nothing was moved.`)
    }
    // Before the choice nothing may be chosen: then it is sure what the button is about.
    if (!step || step.now.ready) throw unsure
    if (!(await this.page.call<boolean>('moveRow', String(step.row), step.title, 'choose'))) {
      throw unsure
    }
    const chosen = await this.page.poll(async () => {
      const now = await look()
      if (!now?.ready) return null
      const next = moveStep(now.rows, folder)
      if (!next || next === 'here' || next.how !== 'choose') return null
      const current = now.rows.flatMap((row, i) => (row.current ? [i] : []))
      return current.length === 1 && current[0] === next.row
    }, this.by(MENU_MS))
    if (!chosen) throw unsure
    return 'chosen'
  }

  /** The next one to change: first what is in the page now, whatever the order was. */
  private async nextOf(left: Several): Promise<Several[number] | undefined> {
    if (this.state.at === 'new' || this.page.kind === 'gmail') return undefined
    const shown = new Set((await this.rows())?.map((row) => row.key))
    return left.find(({ key }) => shown.has(key))
  }

  private async several(
    keys: Several,
    next: (left: Several) => Promise<Several[number] | undefined>,
    change: (one: Several[number]) => Promise<unknown>,
  ): Promise<MailWebChanged> {
    const done: string[] = []
    const left = (): Several => keys.filter(({ key }) => !done.includes(key))
    let error: string | undefined
    while (left().length > 0 && this.until - Date.now() > CHANGE_NEEDS_MS) {
      const one = await next(left())
      if (!one || this.state.stopped?.()) break
      try {
        if (!(await change(one))) break
      } catch (e) {
        error = e instanceof Error ? e.message : String(e)
        break
      }
      done.push(one.key)
    }
    return { done, left: left().map(({ key }) => key), ...(error && { error }) }
  }

  /** Changes mails one after another, until one of them fails or the time is up. */
  private changeAll(keys: Several, change: Change): Promise<MailWebChanged> {
    return this.several(
      keys,
      async (left) => (await this.nextOf(left)) ?? left[0],
      ({ key, near }) => this.change(key, change, near),
    )
  }

  /**
   * As many as can be done with the buttons of the rows in view. The rows below come up when others
   * go away. Without such a button for the one, there is none for the next either.
   */
  quickAll(keys: Several, change: Change): Promise<MailWebChanged> {
    const been = new Set<Part>()
    const inOtherPart = async (left: Several): Promise<Several[number] | undefined> => {
      const selected = (await this.tabs())?.selected
      const part = left
        .map(({ near }) => near?.tab)
        .find((t) => t && t !== selected && !been.has(t))
      if (!selected || !part) return undefined
      been.add(part)
      await this.toPart(part)
      return this.nextOf(left)
    }
    return this.several(
      keys,
      async (left) => (await this.nextOf(left)) ?? (await inOtherPart(left).catch(() => undefined)),
      ({ key }) => this.quick(key, change),
    )
  }

  /** Only with the buttons of the row, so that no mail opens. null when nothing was pressed. */
  async quick(key: string, change: Change, part?: Part): Promise<{ done: true } | null> {
    const inView = async (): Promise<MailRow | undefined> =>
      (await this.rows())?.find((r) => r.key === key)
    let row = await inView()
    if (!row && part) {
      const there = await this.toPart(part).then(
        () => true,
        () => false,
      )
      if (there) row = await inView()
    }
    if (!row) return null
    if (this.isSo(row, change)) return { done: true }
    // The buttons can come a moment after the pointer is on the row.
    const pressed = await this.page.poll(() => this.pressOn(key, change), this.by(1000))
    return pressed ? this.confirm(() => this.did(key, change)) : null
  }

  private isSo(row: MailRow | undefined, change: Change): boolean {
    if (change === 'seen' || change === 'unread') return row?.unread === (change === 'unread')
    if (change === 'star' || change === 'unstar') return row?.starred === (change === 'star')
    return !row
  }

  private async did(key: string, change: Change): Promise<boolean> {
    const rows = await this.rows()
    return (
      !!rows &&
      this.isSo(
        rows.find((r) => r.key === key),
        change,
      )
    )
  }

  private async confirm(done: () => Promise<boolean>): Promise<{ done: true }> {
    if (await this.page.poll(done, this.by(EFFECT_MS))) return { done: true }
    throw new Error(
      `The page of ${this.box.name} did not show that it worked. Look there before you try again.`,
    )
  }

  /** What the page shows now is old once the mail is gone, so nobody reads it as the next one. */
  private async pressOn(key: string, change: Change): Promise<boolean | null> {
    const { kind } = this.page
    if (change === 'archive' || change === 'trash') await this.page.call('remember', kind)
    return this.page.call<boolean>('command', kind, key, COMMANDS[change])
  }

  /** Presses the command once: a second press could hit the next message. */
  private async pressCommand(
    key: string,
    change: Change,
    done: () => Promise<boolean>,
  ): Promise<boolean> {
    const { kind } = this.page
    const pattern = COMMANDS[change]
    if (await this.pressOn(key, change)) return true
    await this.page.call('open', kind, key)
    const pressed = await this.page.poll(
      async () =>
        // Opening a mail may already have marked it as read.
        (change === 'seen' && (await done())) || (await this.pressOn(key, change)),
      await this.barUntil(),
    )
    if (pressed) return true
    await this.page.call('menu', kind, key)
    return !!(await this.page.poll(
      () => this.page.call<boolean>('menuCommand', pattern),
      this.by(3000),
    ))
  }

  private async changeInGmail(key: string, change: Change): Promise<{ done: true }> {
    if (change === 'star' || change === 'unstar') {
      throw new Error('In Gmail on the web Atrium cannot add or remove a star.')
    }
    await this.openByAddress(key)
    await this.message(key, false)
    // Gmail marks a mail as read when it opens.
    if (change === 'seen') return { done: true }
    const pressed = await this.page.poll(
      () => this.page.call<boolean>('command', 'gmail', key, COMMANDS[change], GMAIL_ACT[change]),
      this.by(4000),
    )
    if (!pressed) {
      throw new Error(`Atrium did not find the button for this in the page of ${this.box.name}.`)
    }
    // Each of these closes the mail and goes back to the list.
    const left = await this.page.poll(async () => {
      const now = await this.page.call<{ here: boolean }>('message', 'gmail', key)
      return !!now && !now.here
    }, this.by(EFFECT_MS))
    if (left) return { done: true }
    throw new Error(
      `The page of ${this.box.name} did not show that it worked. Look there before you try again.`,
    )
  }

  private async withSubject(folder: MailWebPlace, subject: string): Promise<Set<string>> {
    const rows = await this.openFolder(folder)
    const same = rows.filter((row) => !subject || tidy(row.subject).endsWith(tidy(subject)))
    return new Set(same.map((row) => row.key))
  }

  /** The last step of the text: the signature that the person saw, or else any. */
  private async finish(
    text: string,
    more: Signature,
    answer: boolean,
    kept: boolean,
  ): Promise<Signed> {
    if (!more.own_sign) return this.sign(text, more, answer)
    if (kept) return 'page'
    if (!more.formatted?.length) return 'none'
    return this.addFormatted(text, more.formatted, more.pictures ?? [])
  }

  /**
   * Makes sure there is a signature under the text: that of the page, and when it puts none there the
   * one from Atrium. Not every mailbox has one in Outlook for new mail.
   */
  private async sign(
    text: string,
    { signature = '', picture, formatted, pictures = [] }: Signature,
    answer: boolean,
  ): Promise<Signed> {
    let signed: Signed = 'none'
    await this.page.poll(
      async () => {
        const page = await this.page.call<ComposeFacts>('compose')
        if (page) signed = signatureIn(page, text, answer)
        return signed !== 'none'
      },
      this.by(SIGN_MS),
      WRITE_STEP_MS,
    )
    if (signed !== 'none' || !signature) return signed
    if (formatted?.length) return this.addFormatted(text, formatted, pictures)
    const more = signatureAfter(text, signature)
    if (more) await this.page.call('addBelow', text, more)
    const there = await this.page.poll(async () => {
      const page = await this.page.call<ComposeFacts>('compose')
      return !!page && bodyHas(page.body, `${text}\n${more}`)
    }, this.by(5000))
    if (!there) {
      throw new Error(`The page of ${this.box.name} did not take the signature. Nothing was sent.`)
    }
    return !picture || (await this.addPicture(picture)) ? 'atrium' : 'text'
  }

  /**
   * Looks at the signature of the page before anything is written, for a mail of which the person saw
   * the signature in Atrium. That of the page stays when it is the same one: its pictures are there
   * already. True when it stays. Otherwise there is none left, and `sign` puts the right one there.
   */
  private async ownSign(
    { formatted = [], pictures = [], keep_sign: keep }: Signature,
    answer: boolean,
  ): Promise<boolean> {
    const look = (): Promise<PageSign | null> => this.page.call<PageSign>('sign', answer)
    const there = await this.page.poll(async () => {
      const now = await look()
      return now?.sure ? now : null
    }, this.by(SIGN_MS))
    const page = there ?? (await look())
    if (!page) return false
    if (keep && sameSign(page, formatted, pictures)) return true
    if (!page.sure) return false
    await this.page.call('dropSign', answer)
    // A page that is still busy can put it back.
    await wait(300)
    if (await this.page.poll(async () => !(await look())?.sure, this.by(3000))) return false
    throw new Error(
      `The page of ${this.box.name} keeps its own signature under this mail. Nothing was sent.`,
    )
  }

  /** The signature with its fonts, links and pictures, as somebody had it in another program. */
  private async addFormatted(
    text: string,
    formatted: MailWebNode[],
    pictures: NonNullable<Signature['pictures']>,
  ): Promise<Signed> {
    await this.page.call('addFormatted', text, JSON.stringify(formatted))
    const bare = (value: string): string => value.replace(/[\s\u200b\ufeff]+/g, '').toLowerCase()
    const words = bare(nodeWords(formatted))
    const there = await this.page.poll(async () => {
      const page = await this.page.call<ComposeFacts>('compose')
      return !!page && bare(page.body).includes(words)
    }, this.by(5000))
    if (!there) {
      throw new Error(`The page of ${this.box.name} did not take the signature. Nothing was sent.`)
    }
    let all = true
    for (const picture of pictures) all = (await this.addPicture(picture)) && all
    return all ? 'atrium' : 'text'
  }

  /** Puts the logo or photo in the signature. A mail without it is still a good mail. */
  private async addPicture(picture: NonNullable<Signature['pictures']>[number]): Promise<boolean> {
    const { name, type, width, data, link = '' } = picture
    const src = `data:${type};base64,${data}`
    if (!(await this.page.call<boolean>('addPicture', pictureLine(name), name, src))) return false
    const there = await this.page.poll(
      () => this.page.call<boolean>('sizePicture', String(width), name, link),
      this.by(PICTURE_MS),
    )
    // The page sends it to its server before the mail can be saved with it.
    if (there) await wait(1500)
    return !!there
  }

  private async write(
    mail: Mail,
    action: 'send' | 'draft',
    more: Signature & Formatted,
  ): Promise<{ done: true; signature: Signed }> {
    // Formatting does not go in the address, so then only the rest does.
    const plain = more.body ? { ...mail, text: '' } : mail
    if (action === 'send') return this.writeAndSend(mail, plain, more)
    // What is there now, to know the new one by when the page itself says nothing.
    const before = await this.withSubject('drafts', mail.subject)
    await this.openCompose(plain)
    await this.fill(plain, true)
    const kept = !!more.own_sign && (await this.ownSign(more, false))
    const text = await this.putText(mail.text, more)
    await this.attachAll(mail.files ?? [])
    const signature = await this.finish(text, more, false, kept)
    if ((await this.save()) || (await this.appeared('drafts', mail.subject, before))) {
      return { done: true, signature }
    }
    throw new Error(`The page of ${this.box.name} did not show that the draft was saved.`)
  }

  private async openCompose(mail: Mail): Promise<void> {
    this.go(composeUrl(this.box, mail, this.page.url))
    await this.leave()
    await this.ready()
  }

  /**
   * A new mail, written in the page where the mail is, as a person does it: nothing has to load, and
   * the sent mail beside it shows that it went out. When that does not work there, the page to write
   * in opens by its address, which takes a load for each step.
   */
  private async writeAndSend(
    mail: Mail,
    plain: Mail,
    more: Signature & Formatted,
  ): Promise<{ done: true; signature: Signed }> {
    const quick = await this.newBesideSent()
    let before = quick
    if (!before) {
      before = datesOf(await this.openFolder('sent'))
      await this.openCompose(plain)
    }
    return this.orDiscard(async () => {
      await this.fill(plain, false, !!quick)
      const kept = !!more.own_sign && (await this.ownSign(more, false))
      const text = await this.putText(mail.text, more)
      await this.attachAll(mail.files ?? [])
      const signature = await this.finish(text, more, false, kept)
      await this.sameFiles((mail.files ?? []).map(({ name }) => name))
      // The page can put its own back after a moment, such as an empty subject.
      const last = await this.page.call<ComposeFacts>('compose')
      const whole = !!last && (!more.body || bodyHolds(last.body, text))
      if (!whole || notAsAsked(last, plain).length > 0) {
        throw new Error(`The mail in ${this.box.name} changed meanwhile. Nothing was sent.`)
      }
      await this.press({ subject: mail.subject, text: mail.text, before }, !!quick)
      return { done: true, signature }
    })
  }

  /**
   * Opens a new mail next to the list of sent mail, and gives what was in that list. null when the
   * page does not do that as Atrium knows it. Nothing is written yet then.
   */
  private async newBesideSent(): Promise<Map<string, number> | null> {
    if (this.page.kind !== 'outlook' || this.box.provider === 'owa' || this.state.careful) {
      return null
    }
    if (this.state.at === 'browsing') await this.ready()
    else await this.toInbox()
    const look = (): Promise<ComposeFacts | null> => this.page.call<ComposeFacts>('compose')
    const rows = await this.showSent().catch(() => null)
    // A mail that is open there already is not the one to write in.
    if (!rows || (await look())?.open !== false) return null
    this.state.at = 'elsewhere'
    const pressed = await this.page.poll(
      () => this.page.call<boolean>('button', COMMANDS.newMail),
      this.by(1500),
      WRITE_STEP_MS,
    )
    if (!pressed) return null
    const shared = sharedAddress(this.box)
    // Around the mail are other addresses, so here only its own form tells who sends it.
    const right = await this.page.poll(
      async () => {
        const page = await look()
        return !!page?.open && page.to.found && (!shared || !!page.sender?.includes(shared))
      },
      this.by(4000),
      WRITE_STEP_MS,
    )
    return right ? datesOf(rows) : null
  }

  /** The newest sent mail, in the page as it is: without a load, so what it is sending goes on. */
  private async showSent(): Promise<MailRow[]> {
    const until = this.by(SENT_LIST_MS)
    const open = await this.page.poll(() => this.toSent(), until, WRITE_STEP_MS)
    if (!open) throw new Error(`The page of ${this.box.name} did not open the sent mail.`)
    return this.settledRows(() => this.toSent(), undefined, until)
  }

  private sentPressed = 0
  /** True once the page lists the sent mail and nothing of the folder before it. */
  private async toSent(): Promise<boolean> {
    const facts = await this.page.facts()
    if (!facts) return false
    this.lang = facts.lang
    const sent = sentFolder(facts)
    if (sent?.selected && !facts.searching) {
      if (!this.sentPressed) return true
      // Until its rows come, those of the other folder are still there.
      const old = (await this.rows())?.length && !(await this.page.call('replaced', this.page.kind))
      return !old
    }
    if (Date.now() - this.sentPressed < PRESS_AGAIN_MS) return false
    if (!sent) {
      if (await openTree(this.page, facts)) this.sentPressed = Date.now()
      return false
    }
    const step = stepTo(facts, sent.key, 'open')
    if (!step || step === 'there') return false
    await this.page.call('remember', this.page.kind)
    if (await this.page.call<boolean>('pressFolder', step.press, 'open')) {
      this.sentPressed = Date.now()
      this.state.at = 'browsing'
    }
    return false
  }

  /** Does the rest of a mail. When that fails before Send, its half written draft goes too. */
  private async orDiscard<T>(task: () => Promise<T>): Promise<T> {
    try {
      return await task()
    } catch (error) {
      const keep = error instanceof Final && error.keep
      if (!this.state.pressedSend && !keep) await this.discard()
      throw error
    }
  }

  /** Throws away the mail that Atrium was writing, or the next try would find it in the way. */
  private async discard(): Promise<void> {
    const texts = (await this.questions()).map(({ text }) => text)
    if (!(await this.page.call<boolean>('button', COMMANDS.discard))) return
    await this.page.poll(
      async () => {
        const asked = (await this.questions()).find(({ text }) => !texts.includes(text))
        if (asked) await this.page.call('answer', asked.text, COMMANDS.discardNow)
        return (await this.page.call<Notices>('notices'))?.composing === false
      },
      Math.max(this.by(2000), Date.now() + 500),
      150,
    )
  }

  private async questions(): Promise<Question[]> {
    return (await this.page.call<Question[]>('questions')) ?? []
  }

  /** Puts a text with formatting in the mail. Gives the words to know it by, or the plain text. */
  private async putText(text: string, { body, body_pictures = [] }: Formatted): Promise<string> {
    if (!body) return text
    await this.page.call('putBody', JSON.stringify(body))
    const words = nodeWords(body)
    const there = await this.page.poll(async () => {
      const page = await this.page.call<ComposeFacts>('compose')
      return !!page && bodyHolds(page.body, words)
    }, this.by(5000))
    if (!there) {
      throw new Error(`The page of ${this.box.name} did not take the text. Nothing was sent.`)
    }
    for (const picture of body_pictures) {
      if (await this.addPicture(picture)) continue
      throw new Error(
        `The page of ${this.box.name} did not take a picture in the text. Nothing was sent.`,
      )
    }
    return body_pictures.reduce((left, { name }) => left.replace(pictureLine(name), ''), words)
  }

  /** The names that the mail shows as a file, once nothing is on its way any more. */
  private async shownFiles(names: string[], ms: number, were = false): Promise<string[]> {
    let seen: string[] = []
    let calm = 0
    let gone = 0
    await this.page.poll(async () => {
      const now = await this.page.call<{ names: string[]; busy: boolean }>(
        'attached',
        JSON.stringify(names),
      )
      seen = now?.names ?? []
      calm = now && !now.busy && seen.length === names.length ? calm + 1 : 0
      // `were`: they were there. The page takes a file away when it cannot send it to its server.
      gone = were && seen.length < names.length ? gone || Date.now() : 0
      if (gone && Date.now() - gone > FILE_SHOWN_MS) return true
      // Twice, because a page can show the name before it says that it is busy.
      return calm > 1
    }, this.by(ms))
    return calm > 1 ? seen : seen.slice(0, names.length - 1)
  }

  /** Adds the files one by one. A mail without one of them must not go out. */
  private async attachAll(files: NonNullable<Mail['files']>): Promise<void> {
    for (const { name, type, data } of files) {
      const problem = new Error(
        `The page of ${this.box.name} did not take the file “${name}”. Nothing was sent.`,
      )
      for (let at = 0; at < data.length; at += FILE_PIECE) {
        await this.page.call('filePiece', name, data.slice(at, at + FILE_PIECE))
      }
      const seen = async (): Promise<boolean> =>
        !!(await this.page.call<{ names: string[] }>('attached', JSON.stringify([name])))?.names
          .length
      if (await seen()) throw problem // the page says that name already, so nothing would be sure
      // A picture that is pasted goes in the text.
      const ways = type.startsWith('image/') ? ['drop'] : ['paste', 'drop']
      let there = false
      for (const how of ways) {
        await this.page.call('attach', name, type, how)
        there = !!(await this.page.poll(seen, this.by(FILE_SHOWN_MS)))
        if (there) break
      }
      await this.page.call('dropFiles')
      if (!there || (await this.shownFiles([name], FILE_SENT_MS, true)).length === 0) throw problem
    }
  }

  /** Looks once more, right before sending, whether every file is in the mail. */
  private async sameFiles(names: string[], ms = 10_000): Promise<void> {
    if (names.length === 0) return
    const seen = await this.shownFiles(names, ms)
    if (seen.length === names.length) return
    throw new Error(
      `The page of ${this.box.name} does not show all files in this mail. Nothing was sent.`,
    )
  }

  /**
   * Presses Send, and only comes back when the mail went out: the page says so, or the mail is with
   * the sent mail. `beside`: that folder can open in this page while it is still sending. Any other
   * page has to load it, so that waits until the mail must be out.
   */
  private async press(mail: Omit<Wanted, 'since'>, beside: boolean): Promise<void> {
    let old = await this.page.call<Notices>('notices')
    if (old && saysSent(old) && !beside) {
      // Of the mail before this one.
      await this.page.poll(async () => {
        old = await this.page.call<Notices>('notices')
        return !!old && !saysSent(old)
      }, this.by(5000))
    }
    const says = !!old && !saysSent(old)
    if (this.until - Date.now() < SEND_NEEDS_MS || !old || (!says && !beside)) {
      throw new Error(`${this.box.name} was too slow to send this mail. Nothing was sent.`)
    }
    const asked = (await this.questions()).map(({ text }) => text)
    await this.page.stayOpen()
    const wanted: Wanted = { ...mail, since: Date.now() }
    this.state.isOut = false
    this.state.pressedSend = true
    if ((await this.page.call<boolean>('send', COMMANDS.send)) === false) {
      this.state.pressedSend = false
      throw new Error(
        `Atrium did not find the Send button in the page of ${this.box.name}. Nothing was sent.`,
      )
    }
    const isThere = async (): Promise<boolean> => {
      if (!(await this.toSent())) return false
      this.state.isOut = isSentIn((await this.rows()) ?? [], wanted)
      return this.state.isOut
    }
    if (beside) this.state.looksOut = () => isThere().catch(() => false)

    let reminded = false
    const question = { text: '', since: 0 }
    const end = await this.page.poll(
      async (): Promise<'sent' | 'asks' | null> => {
        const now = await this.page.call<Notices>('notices')
        if (!now) return null
        if (says && saysSent(now)) return 'sent'
        if (!now.composing) return beside && (await isThere()) ? 'sent' : null
        const asks = (await this.questions()).find(({ text }) => !asked.includes(text))
        if (!asks) {
          question.text = ''
          return null
        }
        const goOn = reminded ? null : goesOnWith(asks)
        if (goOn) {
          reminded = !!(await this.page.call<boolean>('answer', asks.text, COMMANDS.sendAnyway))
          return null
        }
        if (question.text !== asks.text) {
          Object.assign(question, { text: asks.text, since: Date.now() })
        }
        return Date.now() - question.since > ASKS_MS ? 'asks' : null
      },
      this.by(beside ? PROOF_MS : NOTICE_MS),
      WRITE_STEP_MS,
    )
    if (end === 'sent') {
      // The next mail can go on from here.
      if (beside) this.state.at = 'browsing'
      return
    }
    const page = await this.page.call<Notices>('notices')
    // With the mail and the question both still open, it did not go.
    if (end === 'asks' && page?.composing && !reminded) {
      this.state.pressedSend = false
      throw new Final(
        `${this.box.name} asks something first: “${question.text.slice(0, 150)}”. Nothing was sent. Send this mail in the page of the mailbox.`,
        true,
      )
    }
    // An open mail means the page refuses something: leave it, and do not say it went.
    if (page && !page.composing) {
      // A mail with pictures can take a moment to show there.
      for (let look = 0; look < SENT_LOOKS && Date.now() < this.until; look++) {
        if (look > 0) await wait(SENT_AGAIN_MS)
        const rows = await this.openFolder('sent').catch(() => [])
        this.state.isOut = isSentIn(rows, wanted)
        if (this.state.isOut) return
      }
    }
    throw new Error(
      `${this.box.name} did not show that the mail was sent. Look in your sent mail before you try again.`,
    )
  }

  /**
   * An answer to a mail, left with the drafts or sent. The page fills in who gets it, the subject and
   * the mail that it answers, as it does for a person. Tells who it is for, because that is the one
   * thing nobody asked for in so many words. It only sends to exactly the people of `mail`.
   */
  private async reply(
    key: string,
    mail: Mail,
    action: 'send' | 'draft',
    more: Answer,
  ): Promise<{ done: true; to: string[]; signature: Signed }> {
    const { kind } = this.page
    const { near, forward } = more
    if (kind === 'gmail') {
      await this.openByAddress(key)
      await this.message(key, false)
    } else {
      if (!(await this.locate(key, near))) throw this.notFound()
      await this.openRow(key)
    }
    const look = (): Promise<ComposeFacts | null> => this.page.call<ComposeFacts>('compose')
    if ((await look())?.open) {
      throw new Error(`An answer to that mail is already open in ${this.box.name}. Look there.`)
    }
    const press = (pattern: string): Promise<boolean | null> =>
      this.page.poll(() => this.page.call<boolean>('button', pattern), this.by(4000))
    this.state.at = 'elsewhere'
    // A mail to one person can have no button to answer everybody.
    const pressed = forward
      ? await press(COMMANDS.forward)
      : (more.reply_all && (await press(COMMANDS.replyAll))) || (await press(COMMANDS.reply))
    if (!pressed) {
      throw new Error(`Atrium did not find the button to answer in the page of ${this.box.name}.`)
    }
    const opened = await this.page.poll(async () => {
      const page = await look()
      if (!page?.open) return null
      return forward || page.to.people > 0 || page.to.emails.length > 0 ? page : null
    }, this.by(FIND_MS))
    if (!opened) throw new Error(`${this.box.name} did not open an answer. Nothing was saved.`)
    const finish = (): Promise<{ done: true; to: string[]; signature: Signed }> =>
      this.finishReply(key, mail, action, more)
    return action === 'send' ? this.orDiscard(finish) : finish()
  }

  /** The rest of an answer that is open: who gets it, the text and the files. */
  private async finishReply(
    key: string,
    mail: Mail,
    action: 'send' | 'draft',
    more: Answer,
  ): Promise<{ done: true; to: string[]; signature: Signed }> {
    const { forward } = more
    const look = (): Promise<ComposeFacts | null> => this.page.call<ComposeFacts>('compose')
    if (forward) await this.address(mail)
    if (action === 'send') {
      // The names can come a moment after the answer opens.
      const right = await this.page.poll(
        async () => {
          const page = await look()
          return !!page && goesTo(page, mail)
        },
        this.by(5000),
        WRITE_STEP_MS,
      )
      if (!right) {
        throw new Final(
          `${this.box.name} would send this ${forward ? 'mail' : 'answer'} to other people than you see here. Nothing was sent. Answer it in the page of the mailbox.`,
        )
      }
    }
    const kept = !!more.own_sign && (await this.ownSign(more, true))
    if (!more.body && mail.text.trim()) await this.page.call('setBody', mail.text)
    const text = await this.putText(mail.text, more)
    const holds = (body: string): boolean =>
      more.body ? bodyHolds(body, text) : bodyHas(body, text)
    const filled = await this.page.poll(
      async () => {
        const page = await look()
        return page && holds(page.body) ? page : null
      },
      this.by(5000),
      WRITE_STEP_MS,
    )
    if (!filled) {
      throw new Error(`The page of ${this.box.name} did not take the text of the answer.`)
    }
    await this.attachAll(mail.files ?? [])
    const signed = await this.finish(text, more, true, kept)
    const to = [...new Set([...filled.to.emails, ...filled.cc.emails])]
    if (action === 'send') {
      const last = await look()
      const shared = sharedAddress(this.box)
      if (!last || !goesTo(last, mail) || !holds(last.body)) {
        throw new Error(`The answer in ${this.box.name} changed meanwhile. Nothing was sent.`)
      }
      if (shared && !last.emails.includes(shared)) {
        throw new Error(
          `The page does not show that this mail goes out from ${shared}. Nothing was sent. Write it in Atrium yourself.`,
        )
      }
      const own = (mail.files ?? []).map(({ name }) => name)
      await this.sameFiles([...new Set([...own, ...(more.with ?? [])])], 30_000)
      await this.press({ key, subject: '', text: mail.text }, this.page.kind === 'outlook')
      return { done: true, to, signature: signed }
    }
    if (!(await this.save())) {
      throw new Error(
        `The page of ${this.box.name} did not show that the answer was saved. Look in the drafts.`,
      )
    }
    return { done: true, to, signature: signed }
  }

  /** Saves the mail that is open. False when the page does not say that it did. */
  private async save(): Promise<boolean> {
    const says = async (): Promise<boolean> =>
      (await this.sees(saysSaved)) || !!(await this.page.call<boolean>('says', SAVED_WORDS))
    const before = await says()
    await this.page.call('save')
    // It can still say so of a moment ago, when the text was not there yet.
    if (before) await wait(2500)
    return !!(await this.page.poll(says, this.by(NOTICE_MS)))
  }

  private async sees(says: (notices: Notices) => boolean): Promise<boolean> {
    const notices = await this.page.call<Notices>('notices')
    return !!notices && says(notices)
  }

  private async appeared(
    folder: MailWebPlace,
    subject: string,
    before: Set<string>,
  ): Promise<boolean> {
    // Without a subject any other mail that comes in would count.
    if (!subject) return false
    return [...(await this.withSubject(folder, subject))].some((key) => !before.has(key))
  }

  /** Fills in who gets the mail that is open, as far as that is not there yet. */
  private async address(mail: Mail, missing: string[] = ['to', 'cc', 'bcc']): Promise<void> {
    for (const kind of ['to', 'cc', 'bcc'] as const) {
      if (!missing.includes(kind) || mail[kind].length === 0) continue
      const page = await this.page.call<ComposeFacts>('compose')
      // Only an empty field: adding to a half filled one could address someone twice.
      if (page && (page[kind].people > 0 || page[kind].emails.length > 0)) continue
      const people = `${mail[kind].map((p) => p.email).join('; ')};`
      await this.page.poll(() => this.page.call<boolean>('addPeople', kind, people), this.by(2000))
    }
  }

  /**
   * Makes the page hold exactly this mail, or gives up before anything is sent. `empty`: it opened
   * without anything in it, so nothing comes by itself.
   */
  private async fill(mail: Mail, touch: boolean, empty = false): Promise<void> {
    const look = (): Promise<ComposeFacts | null> => this.page.call<ComposeFacts>('compose')
    const opened = await this.page.poll(
      async () => {
        const page = await look()
        return page?.open ? page : null
      },
      this.by(FIND_MS),
      WRITE_STEP_MS,
    )
    if (!opened) {
      throw new Error(`${this.box.name} did not open a new mail. Nothing was sent.`)
    }
    // The page fills in the address by itself, a moment after it opens.
    let wrong = notAsAsked(opened, mail)
    const good = async (): Promise<boolean> => {
      const page = await look()
      if (page) wrong = notAsAsked(page, mail)
      return !!page && wrong.length === 0
    }
    if (!empty) await this.page.poll(good, this.by(2500), WRITE_STEP_MS)

    await this.address(mail, wrong)
    // A page keeps a draft only after a change.
    if (touch || wrong.includes('subject')) await this.page.call('setSubject', mail.subject)
    if (wrong.includes('body')) await this.page.call('setBody', mail.text)

    if (!(await this.page.poll(good, this.by(5000), WRITE_STEP_MS))) {
      const what = { to: 'To', cc: 'Cc', bcc: 'Bcc', subject: 'the subject', body: 'the text' }
      throw new Error(
        `The page of ${this.box.name} did not take ${wrong.map((w) => what[w]).join(', ')} as asked. Nothing was sent.`,
      )
    }
    const shared = sharedAddress(this.box)
    if (shared && !(await look())?.emails.includes(shared)) {
      throw new Final(
        `The page does not show that this mail goes out from ${shared}. Nothing was sent. Write it in Atrium yourself.`,
      )
    }
  }
}
