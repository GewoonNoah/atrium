import type { MailPicture, MailSignature } from '@/api/mail'
import { hasSignature, ownWords, quoteStart } from './mailText'

/**
 * A mail with formatting while it is being written. It is HTML of which two parts have a mark: the
 * signature and the old mail. Everything above those is what somebody wrote. The text of the draft is
 * made from it, for search, previews and mail programs that show no formatting.
 */
export const SIGN_ID = 'Signature'
export const QUOTE_ID = 'atrium-quote'
/** Around everything on its way out, so that text without a font of its own has that of the editor. */
const MAIL_ID = 'atrium-mail'

export const MAIL_FONT = 'Aptos, Calibri, Arial, sans-serif'
export const MAIL_SIZE = '11pt'

const QUOTE_STYLE = 'margin:0 0 0 4px;padding-left:12px;border-left:2px solid #cccccc'

export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] ?? '&quot;')

const LINK = /https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]]/g

function lineHtml(line: string): string {
  let out = ''
  let at = 0
  for (const m of line.matchAll(LINK)) {
    out += escapeHtml(line.slice(at, m.index))
    out += `<a href="${escapeHtml(m[0])}">${escapeHtml(m[0])}</a>`
    at = m.index + m[0].length
  }
  // More than one space in a row would become one.
  return (out + escapeHtml(line.slice(at))).replace(/ {2}/g, ' \u00a0')
}

/** Plain text as simple HTML: every line stays, and lines with > in front become a quote. */
export function textToHtml(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  let out = ''
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    if (!line.startsWith('>')) {
      out += `<div>${lineHtml(line) || '<br>'}</div>`
      continue
    }
    const quoted: string[] = []
    for (; lines[i]?.startsWith('>'); i += 1) quoted.push((lines[i] ?? '').replace(/^> ?/, ''))
    i -= 1
    out += `<blockquote style="${QUOTE_STYLE}">${textToHtml(quoted.join('\n'))}</blockquote>`
  }
  return out
}

/** A picture between the text of a mail or a signature. */
export const pictureHtml = (p: MailPicture): string =>
  `<img src="data:${p.type};base64,${p.data}" alt="${escapeHtml(p.name)}" width="${p.width}" style="width:${p.width}px">`

/** The signature of a mailbox the way it goes out. Empty without one. */
export function signatureHtml(s: MailSignature): string {
  if (s.formatted && s.html) return s.html
  const text = s.text.trim() ? textToHtml(s.text.trimEnd()) : ''
  const p = s.picture
  if (!p) return text
  const image = `<div>${pictureHtml(p)}</div>`
  return text ? `${text}<div><br></div>${image}` : image
}

export const part = (id: string, html: string): string => `<div id="${id}">${html}</div>`

/** A draft that is still only text, for the editor. */
export function draftHtml(text: string, signature: string, signHtml: string): string {
  const quote = quoteStart(text)
  const signed = hasSignature(text, signature)
  const words = signed ? ownWords(text, signature).words : text.slice(0, quote).trim()
  const old = text.slice(quote).trim()
  // Without a mark the signature would be words like all others.
  return (
    textToHtml(words) +
    (signed ? textToHtml('') + part(SIGN_ID, signHtml || textToHtml(signature)) : '') +
    (old ? textToHtml('') + part(QUOTE_ID, textToHtml(old)) : '')
  )
}

/** The old mail as it was, in the place of its text. `old` is that text, with the lines above it. */
export function quoteHtml(old: string, body: string): string {
  const text = old.trim()
  const quoted = text.indexOf('\n>')
  const answer = quoted >= 0 && !text.startsWith('---')
  const head = answer ? text.slice(0, quoted) : text.slice(0, Math.max(0, text.indexOf('\n\n')))
  return answer
    ? `${textToHtml(head)}<blockquote style="${QUOTE_STYLE}">${body}</blockquote>`
    : `${textToHtml(head)}<div><br></div>${body}`
}

export const wrapMail = (html: string): string =>
  `<div id="${MAIL_ID}" style="font-family:${MAIL_FONT};font-size:${MAIL_SIZE}">${html}</div>`

const BLOCKS =
  /^(ADDRESS|ARTICLE|BLOCKQUOTE|CENTER|DD|DIV|DL|DT|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|OL|P|PRE|SECTION|TABLE|TR|UL)$/

/** The text of what is in an element, line by line. */
export function elementText(root: Node): string {
  let out = ''
  const line = (): void => {
    if (out && !out.endsWith('\n')) out = `${out.trimEnd()}\n`
  }
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.nodeValue ?? '').replace(/[\u200b\ufeff]/g, '').replace(/\s+/g, ' ')
      out += /(^|\s)$/.test(out) ? text.trimStart() : text
      return
    }
    if (!(node instanceof Element) || /^(STYLE|SCRIPT|TITLE)$/.test(node.tagName)) return
    const tag = node.tagName
    if (tag === 'BR') out = `${out.replace(/ +$/, '')}\n`
    else if (tag === 'IMG') {
      const name = node.getAttribute('alt')?.trim()
      if (name) out += `[image: ${name}]`
    } else if (tag === 'BLOCKQUOTE') {
      line()
      const inner = elementText(node).replace(/\n+$/, '')
      if (inner)
        out += inner.replace(/^.*$/gm, (l) => (l ? (l.startsWith('>') ? `>${l}` : `> ${l}`) : '>'))
      line()
    } else {
      const block = BLOCKS.test(tag)
      if (block) line()
      if (tag === 'LI') {
        const list = node.parentElement
        const at = list?.tagName === 'OL' ? [...list.children].indexOf(node) + 1 : 0
        out += at > 0 ? `${at + (Number(list?.getAttribute('start')) || 1) - 1}. ` : '- '
      }
      const before = out.length
      node.childNodes.forEach(walk)
      if (tag === 'A') {
        const href = node.getAttribute('href') ?? ''
        const shown = out.slice(before).trim()
        if (/^https?:/i.test(href) && shown && !href.includes(shown.replace(/^https?:\/\//, '')))
          out = `${out.trimEnd()} (${href})`
      }
      if (/^T[DH]$/.test(tag)) out += ' '
      if (block) line()
      if (tag === 'P' && out && !out.endsWith('\n\n')) out += '\n'
    }
  }
  root.childNodes.forEach(walk)
  return out
}

/**
 * The text of a mail in the editor, and apart from that what somebody wrote themselves. `sign` is the
 * signature as it is there, only to see whether it changes.
 */
export function partsOf(root: ParentNode & Node): { text: string; words: string; sign: string } {
  const own = document.createElement('div')
  for (const child of root.childNodes) {
    if (child instanceof Element && (child.id === SIGN_ID || child.id === QUOTE_ID)) break
    own.append(child.cloneNode(true))
  }
  const sign = [...root.children].find((el) => el.id === SIGN_ID)?.innerHTML ?? ''
  return { text: elementText(root).trimEnd(), words: elementText(own).trim(), sign }
}

/**
 * Reads HTML for the editor. The policy of the page keeps style sheets in it from working, so what
 * those say is written on the elements here, which is also what every mail program understands.
 */
export function readHtml(html: string): Document {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  for (const el of [...doc.querySelectorAll('style')].reverse()) {
    try {
      const sheet = new CSSStyleSheet()
      sheet.replaceSync(el.textContent)
      for (const rule of [...sheet.cssRules].reverse()) {
        if (!(rule instanceof CSSStyleRule) || /^(html|body|\*)$/i.test(rule.selectorText)) continue
        for (const found of doc.querySelectorAll(rule.selectorText))
          found.setAttribute('style', `${rule.style.cssText};${found.getAttribute('style') ?? ''}`)
      }
    } catch {
      // A selector that only another mail program knows.
    }
    el.remove()
  }
  const only = doc.body.children.length === 1 ? doc.body.firstElementChild : null
  if (only?.id === MAIL_ID) only.replaceWith(...only.childNodes)
  // Scripts do not run here, and fields of a form have no place in a mail.
  doc.querySelectorAll('script,iframe,object,embed,link,meta,form input,button').forEach((el) => {
    el.remove()
  })
  return doc
}
