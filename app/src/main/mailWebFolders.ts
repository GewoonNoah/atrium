import type { MailWebBox, MailWebFolder, MailWebFolderChange } from '../shared/ipc'
import { wait, type MailPage } from './mailWebPage'
import {
  closedMailbox,
  COMMANDS,
  foldersOf,
  stepTo,
  type FolderStep,
  type PageFacts,
} from './util/mailWebRead'

/** A folder that is not in the tree after this long is not there. */
const MISSING_MS = 2500
/** How long a folder may take to show what is inside before it is pressed again. */
const AGAIN_MS = 2500
const EXPAND_MS = 3000

/** Makes the page show its folders: the list of them can be hidden, and the mailbox closed. */
export async function openTree(page: MailPage, facts: PageFacts): Promise<boolean> {
  if (page.kind !== 'outlook') return false
  if (facts.folders.length === 0) return !!(await page.call<boolean>('button', COMMANDS.pane))
  const closed = closedMailbox(facts)
  return !!closed && !!(await page.call<boolean>('pressFolder', closed, 'expand'))
}

/**
 * Opens a folder, or shows or hides the folders inside it. Folders on the way to it open first. True
 * once it is so, or once it was pressed in the case of `open`.
 */
export async function toFolder(
  page: MailPage,
  key: string,
  how: MailWebFolderChange,
  until: number,
): Promise<boolean> {
  let last = { press: '', at: 0 }
  let missingSince = 0
  const answer = await page.poll(async () => {
    const facts = await page.facts()
    if (!facts) return null
    const step: FolderStep = stepTo(facts, key, how)
    if (step === 'there') return 'yes'
    if (!step) {
      missingSince ||= Date.now()
      if (Date.now() - missingSince > MISSING_MS) return 'no'
      if (last.at === 0 && (await openTree(page, facts))) last = { press: '', at: Date.now() }
      return null
    }
    missingSince = 0
    if (last.press === step.press + step.how && Date.now() - last.at < AGAIN_MS) return null
    const pressed = await page.call<boolean>('pressFolder', step.press, step.how)
    // The number in its name can change between looking and pressing: then look again.
    if (!pressed) return null
    last = { press: step.press + step.how, at: Date.now() }
    return step.how === 'open' ? 'yes' : null
  }, until)
  return answer === 'yes'
}

/** Shows the folders inside all folders. Gives all of them, and which ones it had to open for that. */
export async function openAll(
  page: MailPage,
  box: Pick<MailWebBox, 'provider'>,
  until: number,
): Promise<{ folders: MailWebFolder[]; opened: string[] }> {
  const opened: string[] = []
  const tried = new Set<string>()
  let folders: MailWebFolder[] = []
  while (page.alive && Date.now() < until) {
    const facts = await page.facts()
    if (facts && page.kind === 'outlook' && !tried.has('') && (await openTree(page, facts))) {
      tried.add('')
      await wait(800)
      continue
    }
    if (facts) folders = foldersOf(box, facts)
    const closed = folders.find((f) => f.open === false && !tried.has(f.key))
    if (!closed) break
    tried.add(closed.key)
    if (await toFolder(page, closed.key, 'expand', Math.min(until, Date.now() + EXPAND_MS))) {
      opened.push(closed.key)
      // What is inside can come a moment after the folder says that it is open.
      await wait(300)
    }
  }
  return { folders, opened }
}
