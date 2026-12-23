import type { MailWebBox, MailWebJob, MailWebPlace, MailWebRecent } from '../shared/ipc'
import { wait, type MailPage } from './mailWebPage'
import {
  COMMANDS,
  SAVED_WORDS,
  bodyHas,
  inboxKey,
  inboxTabs,
  notAsAsked,
  parseRow,
  readFacts,
  saysSaved,
  saysSent,
  showsInbox,
  tidy,
  type ComposeFacts,
  type MailRow,
  type Notices,
  type RawRow,
} from './util/mailWebRead'
import {
  composeUrl,
  folderUrl,
  gmailSearchUrl,
  messageUrl,
  sharedAddress,
} from './util/mailWebUrls'

/** An empty list looks the same as one that is still on its way. */
const EMPTY_MS = 6000
const FIND_MS = 12_000
/** How long a page may take to start searching, and then to find something. */
const SEARCH_MS = 15_000
/** Nothing found, once the page no longer says that it is searching. */
const NONE_MS = 1500
const EFFECT_MS = 8000
const NOTICE_MS = 15_000
/** Sending starts only with this much time left to see what comes of it. */
const SEND_NEEDS_MS = 20_000
/** Gmail has these on its buttons in every language. */
const GMAIL_ACT = { archive: '7', trash: '10', seen: '1', unread: '2' } as const

type Change = keyof typeof GMAIL_ACT
type Mail = NonNullable<MailWebJob['mail']>

/** What Atrium did last in the page, so the next job knows where it is. */
export interface JobPage {
  page: MailPage
  at: 'new' | 'inbox' | 'browsing' | 'elsewhere'
  /** Set right before Send is pressed: from then on nobody may say that nothing was sent. */
  pressedSend: boolean
  /** Somebody else needs the page now, so reading ends with what there is. */
  stopped?: () => boolean
}

export class MailJob {
  private readonly page: MailPage
  private lang = ''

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
        return this.list(job.limit ?? 25, job.folder)
      case 'search':
        return this.search(job.text ?? '', job.limit ?? 25, job.folder)
      case 'read':
        return this.read(job.key ?? '', job.near)
      case 'send':
      case 'draft':
        if (!job.mail) throw new Error('There is no mail to write.')
        if (job.key) return this.reply(job.key, job.mail.text, !!job.reply_all, job.near)
        return this.write(job.mail, job.action)
      default:
        return this.change(job.key ?? '', job.action)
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
      const facts = await this.page.facts()
      if (!facts) return null
      const { status } = readFacts(this.box, facts)
      this.lang = facts.lang
      if (status === 'ready' || status === 'signed_out') return status
      // Passing by a sign-in page is normal, staying there is not.
      if (status !== 'elsewhere' || this.page.contents.isLoading()) away = 0
      else if ((away ||= Date.now()) < Date.now() - 5000) return 'signed_out'
      return null
    }, this.until)
    if (status === 'signed_out') {
      throw new Error(`You are signed out of ${this.box.name}. Open it in Atrium and sign in.`)
    }
    if (status) return
    throw new Error(
      this.page.alive
        ? `The page of ${this.box.name} took too long to open. Try again in a moment.`
        : `The page of ${this.box.name} could not be opened. Check your internet connection.`,
    )
  }

  private async rows(): Promise<MailRow[] | null> {
    const rows = await this.page.call<RawRow[]>('rows', this.page.kind)
    return rows && rows.map((row) => parseRow(row, this.lang))
  }

  /** The rows once they stay the same for a moment. */
  private async settledRows(accept: () => Promise<boolean> = async () => true): Promise<MailRow[]> {
    let before = ''
    let emptySince = 0
    const rows = await this.page.poll(async () => {
      const now = await this.rows()
      if (!now || !(await accept())) return null
      if (now.length === 0) {
        if (await this.page.call<boolean>('busy')) emptySince = 0
        else emptySince ||= Date.now()
        return emptySince && Date.now() - emptySince > EMPTY_MS ? now : null
      }
      emptySince = 0
      const keys = now.map((row) => row.key).join()
      const same = keys === before
      before = keys
      return same ? now : null
    }, this.until)
    if (!rows)
      throw new Error(`The list of ${this.box.name} did not appear. Try again in a moment.`)
    return rows
  }

  /** Back in the inbox. From a search or another folder that takes no new page. */
  async toInbox(): Promise<void> {
    if (this.state.at === 'browsing' && this.page.kind === 'outlook') {
      const facts = await this.page.facts()
      const key = facts && inboxKey(facts)
      if (key && (await this.page.call<boolean>('openFolder', key))) {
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

  private async tabs(): Promise<ReturnType<typeof inboxTabs>> {
    const facts = await this.page.facts()
    return facts && inboxTabs(facts)
  }

  /** Another part of the inbox. Its rows come a moment after it is selected. */
  private async openTab(name: string): Promise<MailRow[]> {
    await this.page.call('remember', this.page.kind)
    if (!(await this.page.call<boolean>('pressTab', name))) {
      throw new Error(`The list of ${this.box.name} did not appear. Try again in a moment.`)
    }
    return this.settledRows(async () => {
      const now = await this.rows()
      return now?.length === 0 || !!(await this.page.call<boolean>('renewed', this.page.kind))
    })
  }

  /** The newest mail in the inbox, for each part of it. */
  async recent(limit: number): Promise<Omit<MailWebRecent, 'id'>[]> {
    const part = async (
      tab: MailWebRecent['tab'],
      first: MailRow[],
    ): Promise<Omit<MailWebRecent, 'id'>> => {
      const until = this.by(FIND_MS)
      const rows = await this.collect(first, (found) => found.size >= limit, until)
      // A page that is slow or still busy may have more than it showed.
      const all = rows.length < limit && Date.now() < until && !this.state.stopped?.()
      const complete = all && (await this.page.call<boolean>('busy')) === false
      await this.page.call('scroll', this.page.kind, true)
      return { tab, complete, messages: rows.slice(0, limit) }
    }
    const first = await this.openFolder('inbox')
    const tabs = await this.tabs()
    if (!tabs) return [await part('', first)]
    const out = [await part('focused', first)]
    out.push(await part('other', await this.openTab(tabs.other)))
    await this.openTab(tabs.focused)
    return out
  }

  /** Waits until the page of before is gone, so nothing is read from it. */
  private async leave(): Promise<void> {
    await wait(100)
    if (this.page.kind === 'gmail') await wait(300)
    else await this.page.poll(async () => !this.page.contents.isLoadingMainFrame(), this.until)
  }

  /** Long lists only have the rows that are in view, so scroll until there are enough. */
  private async collect(
    first: MailRow[],
    enough: (rows: Map<string, MailRow>) => boolean,
    until: number,
  ): Promise<MailRow[]> {
    const found = new Map(first.map((row) => [row.key, row]))
    let stuck = 0
    while (!enough(found) && stuck < 3 && Date.now() < until && !this.state.stopped?.()) {
      const moved = await this.page.call<boolean>('scroll', this.page.kind, false)
      await wait(moved ? 200 : 400)
      const size = found.size
      for (const row of (await this.rows()) ?? []) if (!found.has(row.key)) found.set(row.key, row)
      stuck = found.size > size ? 0 : stuck + 1
    }
    return [...found.values()]
  }

  private async upTo(first: MailRow[], limit: number): Promise<{ messages: MailRow[] }> {
    const rows = await this.collect(first, (found) => found.size >= limit, this.by(FIND_MS))
    await this.page.call('scroll', this.page.kind, true)
    return { messages: rows.slice(0, limit) }
  }

  private async list(limit: number, folder?: MailWebPlace): Promise<{ messages: MailRow[] }> {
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
  ): Promise<{ messages: MailRow[] }> {
    return this.upTo(await this.find(text, folder), limit)
  }

  /** The first results. A search goes through all folders, unless it has to stay in one. */
  private async find(text: string, folder?: MailWebPlace): Promise<MailRow[]> {
    if (this.page.kind === 'gmail') {
      if (this.state.at === 'new') await this.toInbox()
      await this.page.call('remember', 'gmail')
      this.go(gmailSearchUrl(this.box, text, this.page.url, folder))
      await this.leave()
      await this.ready()
      return this.settledRows()
    }
    // Outlook searches in the folder that is open, and from the inbox in all of them.
    if (folder && folder !== 'inbox') await this.openFolder(folder)
    else await this.toInbox()
    this.state.at = 'browsing'
    await this.startSearch(text)
    const rows = await this.results()
    if (rows.length > 0 || folder) return rows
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
      return this.page.poll(async () => {
        if ((await this.page.call<boolean>('inFolder')) === false) return true
        // A page that does not show it this way: then only by what is in the list.
        return Date.now() - from > 4000 && this.page.call<boolean>('replaced', this.page.kind)
      }, this.by(800))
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
  private async locate(key: string, near?: MailWebJob['near']): Promise<MailRow | null> {
    if (this.state.at !== 'new') {
      const here = (await this.rows())?.find((row) => row.key === key)
      if (here) return here
    }
    const look = async (first: MailRow[]): Promise<MailRow | null> => {
      const all = await this.collect(first, (found) => found.has(key), this.by(FIND_MS))
      return all.find((row) => row.key === key) ?? null
    }
    let found: MailRow | null
    if (near?.text) found = await look(await this.find(near.text, near.folder))
    else if (near?.folder && near.folder !== 'inbox') {
      found = await look(await this.openFolder(near.folder))
    } else {
      found = await look(await this.openFolder('inbox'))
      const tabs = found ? null : await this.tabs()
      if (tabs) found = await look(await this.openTab(tabs.other))
    }
    // It may have been moved since.
    return found || !near?.subject ? found : look(await this.find(near.subject))
  }

  private notFound(): Error {
    return new Error(`That mail is not in ${this.box.name} any more. List or search again.`)
  }

  /** Opens a mail with a press on its row, and gives its text. */
  private async openRow(key: string): Promise<{ subject: string; text: string }> {
    const open = await this.page.call<{ here: boolean }>('message', this.page.kind, key)
    if (!open?.here) {
      await this.page.call('remember', this.page.kind)
      await this.page.call('open', this.page.kind, key)
    }
    return this.message(key, !open?.here)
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

  private async message(
    key: string,
    fresh: boolean,
  ): Promise<{ subject: string; from: string; date: string; text: string }> {
    let before = ''
    const message = await this.page.poll(async () => {
      const now = await this.page.call<{
        here: boolean
        fresh: boolean
        subject: string
        from: string
        date: string
        text: string
      }>('message', this.page.kind, key)
      if (!now?.here || !now.text || (fresh && !now.fresh)) return null
      const same = now.text === before
      before = now.text
      return same ? now : null
    }, this.by(FIND_MS))
    if (!message) throw new Error(`${this.box.name} did not show that mail. List or search again.`)
    return message
  }

  private async change(key: string, change: Change): Promise<{ done: true }> {
    if (this.page.kind === 'gmail') return this.changeInGmail(key, change)
    const row = await this.locate(key)
    if (!row) throw this.notFound()
    if (this.isSo(row, change)) return { done: true }
    const done = (): Promise<boolean> => this.did(key, change)
    if (!(await this.pressCommand(key, change, done))) {
      throw new Error(`Atrium did not find the button for this in the page of ${this.box.name}.`)
    }
    return this.confirm(done)
  }

  /** Only with the buttons of the row, so that no mail opens. null when nothing was pressed. */
  async quick(key: string, change: Change): Promise<{ done: true } | null> {
    const row = (await this.rows())?.find((r) => r.key === key)
    if (!row) return null
    if (this.isSo(row, change)) return { done: true }
    // The buttons can come a moment after the pointer is on the row.
    const pressed = await this.page.poll(
      () => this.page.call<boolean>('command', this.page.kind, key, COMMANDS[change]),
      this.by(1000),
    )
    return pressed ? this.confirm(() => this.did(key, change)) : null
  }

  private isSo(row: MailRow | undefined, change: Change): boolean {
    if (change === 'seen' || change === 'unread') return row?.unread === (change === 'unread')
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

  /** Presses the command once: a second press could hit the next message. */
  private async pressCommand(
    key: string,
    change: Change,
    done: () => Promise<boolean>,
  ): Promise<boolean> {
    const { kind } = this.page
    const pattern = COMMANDS[change]
    if (await this.page.call<boolean>('command', kind, key, pattern)) return true
    await this.page.call('open', kind, key)
    const pressed = await this.page.poll(
      async () =>
        // Opening a mail may already have marked it as read.
        (change === 'seen' && (await done())) ||
        (await this.page.call<boolean>('command', kind, key, pattern)),
      this.by(3000),
    )
    if (pressed) return true
    await this.page.call('menu', kind, key)
    return !!(await this.page.poll(
      () => this.page.call<boolean>('menuCommand', pattern),
      this.by(3000),
    ))
  }

  private async changeInGmail(key: string, change: Change): Promise<{ done: true }> {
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

  private async write(mail: Mail, action: 'send' | 'draft'): Promise<{ done: true }> {
    const folder = action === 'send' ? 'sent' : 'drafts'
    // What is there now, to know the new one by when the page itself says nothing.
    const before = await this.withSubject(folder, mail.subject)
    this.go(composeUrl(this.box, mail, this.page.url))
    await this.leave()
    await this.ready()
    await this.fill(mail, action === 'draft')

    if (action === 'draft') {
      if ((await this.save()) || (await this.appeared(folder, mail.subject, before)))
        return { done: true }
      throw new Error(`The page of ${this.box.name} did not show that the draft was saved.`)
    }

    const old = await this.page.call<Notices>('notices')
    if (this.until - Date.now() < SEND_NEEDS_MS || !old || saysSent(old)) {
      throw new Error(`${this.box.name} was too slow to send this mail. Nothing was sent.`)
    }
    this.state.pressedSend = true
    if ((await this.page.call<boolean>('send', COMMANDS.send)) === false) {
      this.state.pressedSend = false
      throw new Error(
        `Atrium did not find the Send button in the page of ${this.box.name}. Nothing was sent.`,
      )
    }
    const sent = await this.page
      .poll(() => this.sees(saysSent), this.by(NOTICE_MS))
      .catch(() => null)
    if (sent) return { done: true }
    const page = await this.page.call<Notices>('notices')
    // An open mail means the page asks or refuses something: leave it, and do not say it went.
    if (page && !page.composing) {
      const seen = await this.appeared(folder, mail.subject, before).catch(() => false)
      if (seen) return { done: true }
    }
    throw new Error(
      `${this.box.name} did not show that the mail was sent. Look in your sent mail before you try again.`,
    )
  }

  /**
   * An answer to a mail, left with the drafts. The page fills in who gets it, the subject and the
   * mail that it answers, as it does for a person. Tells who it is for, because that is the one
   * thing nobody asked for in so many words.
   */
  private async reply(
    key: string,
    text: string,
    everybody: boolean,
    near?: MailWebJob['near'],
  ): Promise<{ done: true; to: string[] }> {
    const { kind } = this.page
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
    const pressed = (everybody && (await press(COMMANDS.replyAll))) || (await press(COMMANDS.reply))
    if (!pressed) {
      throw new Error(`Atrium did not find the button to answer in the page of ${this.box.name}.`)
    }
    const opened = await this.page.poll(async () => {
      const page = await look()
      return page?.open && (page.to.people > 0 || page.to.emails.length > 0) ? page : null
    }, this.by(FIND_MS))
    if (!opened) throw new Error(`${this.box.name} did not open an answer. Nothing was saved.`)
    await this.page.call('setBody', text)
    const filled = await this.page.poll(async () => {
      const page = await look()
      return page && bodyHas(page.body, text) ? page : null
    }, this.by(5000))
    if (!filled) {
      throw new Error(`The page of ${this.box.name} did not take the text of the answer.`)
    }
    if (!(await this.save())) {
      throw new Error(
        `The page of ${this.box.name} did not show that the answer was saved. Look in the drafts.`,
      )
    }
    return { done: true, to: [...new Set([...filled.to.emails, ...filled.cc.emails])] }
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

  /** Makes the page hold exactly this mail, or gives up before anything is sent. */
  private async fill(mail: Mail, touch: boolean): Promise<void> {
    const look = (): Promise<ComposeFacts | null> => this.page.call<ComposeFacts>('compose')
    const opened = await this.page.poll(async () => {
      const page = await look()
      return page?.open ? page : null
    }, this.by(FIND_MS))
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
    await this.page.poll(good, this.by(2500))

    for (const kind of ['to', 'cc', 'bcc'] as const) {
      if (!wrong.includes(kind) || mail[kind].length === 0) continue
      const page = await look()
      // Only an empty field: adding to a half filled one could address someone twice.
      if (page && (page[kind].people > 0 || page[kind].emails.length > 0)) continue
      const people = `${mail[kind].map((p) => p.email).join('; ')};`
      await this.page.poll(() => this.page.call<boolean>('addPeople', kind, people), this.by(2000))
    }
    // A page keeps a draft only after a change.
    if (touch || wrong.includes('subject')) await this.page.call('setSubject', mail.subject)
    if (wrong.includes('body')) await this.page.call('setBody', mail.text)

    if (!(await this.page.poll(good, this.by(5000)))) {
      const what = { to: 'To', cc: 'Cc', bcc: 'Bcc', subject: 'the subject', body: 'the text' }
      throw new Error(
        `The page of ${this.box.name} did not take ${wrong.map((w) => what[w]).join(', ')} as asked. Nothing was sent.`,
      )
    }
    const shared = sharedAddress(this.box)
    if (shared && !(await look())?.emails.includes(shared)) {
      throw new Error(
        `The page does not show that this mail goes out from ${shared}. Nothing was sent. Write it in Atrium yourself.`,
      )
    }
  }
}
