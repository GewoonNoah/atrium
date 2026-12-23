import type { WebContents } from 'electron'
import type { MailWebBox } from '../shared/ipc'
import { MAIL_WORLD, mailCall, type MailCall } from './mailWebScript'
import type { PageFacts } from './util/mailWebRead'

const CALL_MS = 8000
const STEP_MS = 200
/** Chromium reports a load that was replaced by another one as failed. */
const ABORTED = -3
/** Going back to an answer to a form, which Chromium does not send again by itself. */
const FORM_IS_GONE = -400

export const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Asks and presses things in the page of a mailbox, from the world of the script there. */
export class MailPage {
  readonly kind: 'gmail' | 'outlook'
  /** The page did not load, or its process ended. */
  failed = false
  /** Asked when a step of the sign-in cannot be shown a second time. True when it starts again. */
  onFormGone: () => boolean = () => false

  constructor(
    readonly contents: WebContents,
    box: MailWebBox,
  ) {
    this.kind = box.provider === 'gmail-web' ? 'gmail' : 'outlook'
    contents.on('did-fail-load', (_event, code, _text, _url, isMainFrame) => {
      if (!isMainFrame || code === ABORTED) return
      this.failed = !(code === FORM_IS_GONE && this.onFormGone())
    })
    contents.on('render-process-gone', () => (this.failed = true))
  }

  get alive(): boolean {
    return !this.contents.isDestroyed() && !this.failed
  }

  get url(): string {
    return this.contents.isDestroyed() ? '' : this.contents.getURL()
  }

  /** Does not wait for the load: a web mail is ready when it shows mail, not when it has loaded. */
  go(url: string): void {
    this.failed = false
    void this.contents.loadURL(url).catch(() => undefined)
  }

  /** null when the page did not answer, for example because it went to another address. */
  async call<T>(name: MailCall, ...args: (string | boolean)[]): Promise<T | null> {
    if (!this.alive || !this.contents.getURL()) return null
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), CALL_MS)
    })
    const answer = this.contents
      .executeJavaScriptInIsolatedWorld(MAIL_WORLD, [{ code: mailCall(name, args) }], true)
      .then(
        (value: unknown) => value as T,
        () => null,
      )
    try {
      return await Promise.race([answer, late])
    } finally {
      clearTimeout(timer)
    }
  }

  /** The start of the text on the page. */
  async text(): Promise<string> {
    if (!this.alive) return ''
    const code = 'document.body ? document.body.innerText.slice(0, 5000) : ""'
    const text: unknown = await this.contents
      .executeJavaScriptInIsolatedWorld(MAIL_WORLD, [{ code }])
      .catch(() => '')
    return typeof text === 'string' ? text : ''
  }

  facts(): Promise<PageFacts | null> {
    return this.call<PageFacts>('facts', this.kind)
  }

  /** Asks again until there is an answer, or gives null at `until` (a time) or when the page ends. */
  async poll<T>(ask: () => Promise<T | null | false>, until: number): Promise<T | null> {
    while (this.alive) {
      const answer = await ask()
      if (answer) return answer
      if (Date.now() + STEP_MS > until) return null
      await wait(STEP_MS)
    }
    return null
  }
}
