/**
 * Runs inside the page of a web mailbox, in a world of its own: the page cannot see or change it,
 * and it has no way back to Atrium other than the answer of each call. It looks and presses like a
 * person does; it never reads cookies or storage and never calls the provider itself. What Outlook
 * loads for its own page is seen by mailWebTap.ts.
 *
 * Plain JavaScript in a string, because the main process has no types for a page. What the answers
 * mean is decided in util/mailWebRead.ts.
 */
export const MAIL_WORLD = 1001

const LIBRARY = String.raw`
const ICONS = /[\uE000-\uF8FF\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g
const EMAIL = /[^\s<>;,:"'()\[\]]+@[^\s<>;,:"'()\[\]]+\.[^\s<>;,:"'()\[\]]+/g
const LIVE = '[role=alert],[role=status],[aria-live=polite],[aria-live=assertive]'
const clean = (s) => (s || '').replace(ICONS, '').replace(/\s+/g, ' ').trim()
const attr = (el, name) => (el && el.getAttribute(name)) || ''
const all = (selector, root) => [...(root || document).querySelectorAll(selector)]
const shown = (el) =>
  !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'
const names = (el) =>
  [attr(el, 'aria-label'), attr(el, 'title'), attr(el, 'data-tooltip'), el.textContent.length < 60 ? el.textContent : '']
    .map((s) => clean(s).replace(/\s*\([^)]*\)$/, ''))
    .filter(Boolean)
const known = new WeakSet()
/** Visible pieces of text outside of messages, buttons and fields. */
function pieces() {
  const out = []
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  while (walk.nextNode()) {
    const text = clean(walk.currentNode.data)
    const el = walk.currentNode.parentElement
    if (text.length < 3 || text.length > 80 || !shown(el)) continue
    if (el.closest('button,[role=button],[role=option],[role=tree],[role=menu],[role=toolbar],[role=search],[role=document],[contenteditable=true],style,script')) continue
    out.push({ text, el })
  }
  return out
}
/** "Searching…": the page has no other sign that it is busy with that. */
const waitingTexts = () => pieces().filter(({ text }) => text.length <= 40 && /(…|\.\.\.)$/.test(text))
let waitedBefore = new Set()

function press(el) {
  el.scrollIntoView({ block: 'nearest' })
  const r = el.getBoundingClientRect()
  const at = { bubbles: true, cancelable: true, composed: true, detail: 1, button: 0, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }
  el.dispatchEvent(new PointerEvent('pointerover', at))
  el.dispatchEvent(new MouseEvent('mouseover', at))
  el.dispatchEvent(new PointerEvent('pointerdown', { ...at, buttons: 1 }))
  el.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }))
  if (el.focus) el.focus()
  el.dispatchEvent(new PointerEvent('pointerup', at))
  el.dispatchEvent(new MouseEvent('mouseup', at))
  el.dispatchEvent(new MouseEvent('click', at))
}

function sendKey(el, name, code, ctrl) {
  const init = { key: name, code: ctrl ? 'Key' + name.toUpperCase() : name, keyCode: code, which: code, ctrlKey: !!ctrl, bubbles: true, cancelable: true, composed: true }
  el.dispatchEvent(new KeyboardEvent('keydown', init))
  if (!ctrl) el.dispatchEvent(new KeyboardEvent('keypress', init))
  el.dispatchEvent(new KeyboardEvent('keyup', init))
}

// Folders

const treeRows = () => all('[role=treeitem]').filter((el) => !el.closest('[role=dialog]')).slice(0, 1200)
/**
 * What a row says by itself, without the rows inside it. Each piece apart: the name, the number and
 * "unread" next to each other would else be one word.
 */
function ownText(el) {
  const out = []
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  while (walk.nextNode()) {
    const inner = walk.currentNode.parentElement.closest('[role=group],[role=treeitem]')
    if (!inner || inner === el || !el.contains(inner)) out.push(walk.currentNode.data)
  }
  return clean(out.join(' ')).slice(0, 200)
}
const rowTitle = (el) => attr(el, 'title') || attr(el.querySelector('[title]'), 'title')

function setValue(el, value) {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement
  el.focus()
  Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

// Writing a mail

const BODY = /message body|berichttekst|tekst van bericht|nachrichtentext|nachrichteninhalt|corps du message|cuerpo del mensaje/i
const SUBJECT = /subject|onderwerp|betreff|objet|asunto|oggetto|assunto/i
const FIELD = {
  to: /^(to|aan|an|à|para|a)(\b|$)/i,
  cc: /^(cc|kopie)(\b|$)/i,
  bcc: /^(bcc|blindkopie|cci|cco)(\b|$)/i,
}
const editors = () => all('[contenteditable=true]').filter((el) => shown(el) && !el.parentElement.closest('[contenteditable=true]'))
function bodyEditor() {
  const list = editors()
  const size = (el) => el.clientWidth * el.clientHeight
  return (
    list.find((el) => BODY.test(attr(el, 'aria-label'))) ||
    list.find((el) => attr(el, 'aria-multiline') === 'true' && !Object.values(FIELD).some((re) => re.test(attr(el, 'aria-label')))) ||
    list.filter((el) => el.clientHeight > 100).sort((a, b) => size(b) - size(a))[0]
  )
}
/** Where the old mail in an answer can start. */
const OLD = '#appendonsend,#divRplyFwdMsg,[id*=reference-message],.gmail_quote,blockquote,hr'
/** The text above the old mail in an answer. null when nothing says where that starts. */
function ownPart(body) {
  const old = body.querySelector(OLD)
  if (!old) return null
  const range = document.createRange()
  range.setStart(body, 0)
  range.setEndBefore(old)
  return range.toString()
}
const filled = (n) => !!clean(n.textContent) || n.nodeType === 1 && (n.tagName === 'IMG' || !!n.querySelector('img'))
/**
 * What the page put above the old mail by itself, while nothing was written there yet. sure is false
 * when nothing says what of it is the signature.
 */
function pageSign(body, answer) {
  const old = all(OLD, body).find((el) => !el.closest('[id^=Signature]'))
  const above = (n) => !old || !n.contains(old) && !old.contains(n) && !!(n.compareDocumentPosition(old) & 4)
  // Without a start of the old mail this can be the signature in there. Outlook puts x_ before those.
  const marked = all('[id^=Signature],[id*=_Signature],.gmail_signature', body).filter((el) => above(el) && (old || !answer || /^Signature/.test(el.id)))
  const parts = marked.filter((el) => !marked.some((other) => other !== el && other.contains(el)))
  if (parts.length) return { parts, sure: true }
  // The names above a quote are no signature.
  const sure = !answer || !!old && !old.matches('blockquote,.gmail_quote')
  return { parts: [...body.childNodes].filter((n) => filled(n) && (!sure || above(n))), sure }
}
/** Where a text is at the start of the body, whatever its line breaks became. Collapsed: not there. */
function rangeOf(body, text) {
  const wanted = text.replace(/\s+/g, '')
  const range = document.createRange()
  range.selectNodeContents(body)
  range.collapse(true)
  const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  let seen = ''
  while (wanted && walk.nextNode()) {
    const data = walk.currentNode.data
    for (let i = 0; i < data.length; i += 1) {
      if (/\s/.test(data[i])) continue
      seen += data[i]
      if (!wanted.startsWith(seen)) return range
      if (seen === wanted) {
        range.setEnd(walk.currentNode, i + 1)
        return range
      }
    }
  }
  return range
}
/** Where a line is, the last time that it is there. null when it is not. */
function lastRange(body, text) {
  const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  let range = null
  while (walk.nextNode()) {
    const at = walk.currentNode.data.lastIndexOf(text)
    if (at < 0) continue
    range = document.createRange()
    range.setStart(walk.currentNode, at)
    range.setEnd(walk.currentNode, at + text.length)
  }
  return range
}
function typeAt(body, range, text) {
  body.focus()
  const selection = getSelection()
  selection.removeAllRanges()
  selection.addRange(range)
  if (!range.collapsed) document.execCommand('delete')
  return document.execCommand('insertText', false, text)
}
/** A text, or an element with its attributes and what is in it, as util/mailWebArgs.ts let through. */
function makeNode(node) {
  if (typeof node === 'string') return document.createTextNode(node)
  const [name, attributes, ...inside] = node
  const el = document.createElement(name)
  for (const [key, value] of Object.entries(attributes)) {
    if (key === 'style') el.style.cssText = value
    else el.setAttribute(key, value)
  }
  el.append(...inside.map(makeNode))
  return el
}
/** The files that are on their way into the page, in pieces. */
const files = new Map()
/** The part of the page with the mail that is being written: its text, its files and who gets it. */
function formOf(body) {
  const to = recipientInput('to')
  let el = body.parentElement
  while (el && el !== document.body && !(to && el.contains(to))) el = el.parentElement
  return el
}
function subjectField() {
  const inputs = all('input').filter((el) => shown(el) && ['', 'text'].includes(attr(el, 'type')) && !el.closest('[role=search]'))
  return (
    inputs.find((el) => /^subject(box)?$/.test(el.name)) ||
    inputs.find((el) => SUBJECT.test(attr(el, 'aria-label') + ' ' + el.placeholder)) ||
    inputs.find((el) => el.maxLength === 255)
  )
}
function recipientInput(kind) {
  const body = bodyEditor()
  const list = [...editors().filter((el) => el !== body), ...all('input,textarea').filter((el) => shown(el) && el !== subjectField() && !el.closest('[role=search]'))]
  return (
    list.find((el) => el.name === kind) ||
    list.find((el) => FIELD[kind].test(clean(attr(el, 'aria-label') || attr(el, 'title') || attr(el, 'placeholder'))))
  )
}
function emailsIn(root, skip) {
  const out = new Set()
  const add = (s) => (String(s || '').match(EMAIL) || []).forEach((e) => out.add(e.toLowerCase().replace(/[.]+$/, '')))
  for (const el of [root, ...all('*', root)]) {
    if (skip && skip.contains(el)) continue
    if (/^(SCRIPT|STYLE)$/.test(el.tagName)) continue
    for (const a of ['title', 'aria-label', 'email', 'data-hovercard-id', 'data-email', 'data-tooltip']) add(attr(el, a))
    if (/^(INPUT|TEXTAREA)$/.test(el.tagName)) add(el.value)
    for (const n of el.childNodes) if (n.nodeType === 3) add(n.data)
  }
  return [...out]
}
/** The addresses in the form of the mail that are of nobody who gets it. */
function senderIn(body) {
  const form = formOf(body)
  if (!form || form === document.body) return []
  const skip = ['to', 'cc', 'bcc'].map(recipientInput).filter(Boolean)
  const out = new Set()
  const look = (el) => {
    if (el === body || skip.includes(el)) return
    if (skip.some((s) => el.contains(s)) || el.contains(body)) return [...el.children].forEach(look)
    emailsIn(el).forEach((email) => out.add(email))
  }
  look(form)
  return [...out]
}
function recipients(kind) {
  const input = recipientInput(kind)
  // Gmail keeps the people in an element or hidden fields with the name of the field.
  const roots = all('[name="' + kind + '"]')
  if (input && !roots.includes(input)) roots.push(input.isContentEditable ? input : input.closest('[role=region],tr') || input)
  const emails = [...new Set(roots.flatMap((root) => emailsIn(root)))]
  const people = input && input.isContentEditable ? all('[contenteditable=false]', input).filter((el) => !el.parentElement.closest('[contenteditable=false]')).length : emails.length
  return { found: !!input, emails, people }
}

// Messages

const holder = (el) => el.closest('[role=option]') || el
function rowElements(kind) {
  if (kind === 'gmail') return all('tr').filter((el) => el.querySelector('[data-legacy-thread-id],[data-thread-id]') && shown(el))
  const marked = [...new Set(all('[data-convid]').map(holder))].filter(shown)
  if (marked.length) return marked
  return all('[role=listbox] [role=option]').filter((el) => shown(el) && !el.closest('[role=search],[role=menu],[role=dialog]') && leaves(el).length >= 3)
}
function keyOf(kind, el) {
  const inside = (name) => attr(el, name) || attr(el.querySelector('[' + name + ']'), name)
  if (kind === 'gmail') return inside('data-legacy-thread-id') || inside('data-thread-id').replace(/^#/, '')
  const id = inside('data-convid') || (el.id.length > 20 ? el.id : '')
  if (id) return id
  let h = 5381
  for (const c of leaves(el).map((l) => l.text).join('|')) h = ((h * 33) ^ c.codePointAt(0)) >>> 0
  return 'h' + h
}
/** The texts of a row in reading order, one per block; words marked by a search stay together. */
function leaves(row) {
  const collect = (skip) => {
    const blocks = new Map()
    const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
    while (walk.nextNode()) {
      const parent = walk.currentNode.parentElement
      if (!clean(walk.currentNode.data) || !shown(parent)) continue
      const out = parent.closest(skip)
      if (out && out !== row && row.contains(out)) continue
      const box = parent.getBoundingClientRect()
      if (box.width <= 1 || box.height <= 1) continue
      let block = parent
      while (block !== row && !attr(block, 'title') && getComputedStyle(block).display === 'inline') block = block.parentElement
      const titled = parent.closest('[title]')
      const have = blocks.get(block)
      if (have) have.text += walk.currentNode.data
      else blocks.set(block, { text: walk.currentNode.data, title: titled && titled !== row && row.contains(titled) ? titled.title : '', bold: Number(getComputedStyle(parent).fontWeight) >= 600 })
    }
    return [...blocks.values()].map((l) => ({ ...l, text: clean(l.text) })).filter((l) => l.text)
  }
  const parts = 'button,[role=button],[role=checkbox],[role=img],svg,i,style,script'
  const visible = collect(parts + ',[aria-hidden=true]')
  return visible.length >= 2 ? visible : collect(parts)
}
function gmailRow(el) {
  const people = all('[email]', el)
  const sender = people[people.length - 1]
  const name = sender && (attr(sender, 'name') || clean(sender.textContent))
  const subject = el.querySelector('.bog') || el.querySelector('[data-legacy-thread-id],[data-thread-id]')
  const snippet = el.querySelector('.y2')
  const dates = all('td [title]', el).filter((e) => /\d/.test(e.title) && !attr(e, 'email'))
  const date = dates[dates.length - 1]
  return {
    from: sender ? name + ' <' + attr(sender, 'email') + '>' : undefined,
    subject: subject ? clean(subject.textContent) : undefined,
    snippet: snippet ? clean(snippet.textContent).replace(/^[-–—]\s*/, '') : undefined,
    date: date ? date.title : undefined,
    unread: el.classList.contains('zE') ? true : el.classList.contains('yO') ? false : undefined,
  }
}
const find = (kind, id) => rowElements(kind).find((el) => keyOf(kind, el) === id)
function bodies(kind) {
  const selector = kind === 'gmail' ? '[data-message-id] .a3s,[data-message-id] [dir=ltr][id]' : '[id^=UniqueMessageBody],[data-test-id=mailMessageBodyContainer],[role=document]'
  const list = all(selector).filter((el) => shown(el) && !el.isContentEditable)
  const labelled = list.length ? list : all('[aria-label]').filter((el) => BODY.test(attr(el, 'aria-label')) && shown(el) && !el.isContentEditable)
  return labelled.filter((el) => !labelled.some((other) => other !== el && other.contains(el)))
}
/** The text of the open mail. A draft opens to go on writing, so there it is in the editor. */
function openText(kind) {
  const list = bodies(kind)
  return list.length || kind === 'gmail' ? list : [bodyEditor()].filter(Boolean)
}
/** A copy in which the pictures show that Outlook is still loading: it hides those behind an empty box of their size. */
function withLatePictures(el) {
  const copy = el.cloneNode(true)
  for (const img of all('img[data-imagetype]', copy)) {
    const box = img.previousElementSibling
    if (img.style.display !== 'none' || !box || box.tagName !== 'DIV') continue
    if (box.childNodes.length || !box.style.width || !box.style.height) continue
    box.remove()
    img.style.removeProperty('display')
  }
  return copy
}
function pressNamed(list, pattern, act) {
  const re = new RegExp(pattern, 'iu')
  const able = list.filter((el) => shown(el) && !el.disabled && attr(el, 'aria-disabled') !== 'true')
  const el = (act && able.find((e) => attr(e, 'act') === act)) || able.find((e) => names(e).some((n) => re.test(n)))
  if (el) press(el)
  return !!el
}
const buttons = (root) => all('button,[role=button],[role=menuitem]', root)
/** The window that asks for a folder. */
const folderDialog = () => all('[role=dialog]').find((el) => shown(el) && el.querySelector('[role=treeitem]'))
const folderRows = (dialog) => all('[role=treeitem]', dialog).slice(0, 1200)
const folderTitle = (el) => clean(attr(el.querySelector('[title]:not(button)'), 'title') || attr(el, 'title') || ownText(el))
/** What the page asks in a window of its own, not the one of the mail or of the folders. */
const questions = () => {
  const body = bodyEditor()
  const list = all('[role=dialog],[role=alertdialog]').filter((el) => shown(el) && !(body && el.contains(body)) && !el.querySelector('[role=treeitem]') && buttons(el).length)
  return list.filter((el) => !list.some((other) => other !== el && el.contains(other)))
}
/** What it asks, without the names of its buttons at the end. */
const questionText = (el) => buttons(el).reverse().reduce((text, b) => {
  const name = clean(b.innerText)
  return name && text.endsWith(name) ? text.slice(0, -name.length).trim() : text
}, clean(el.innerText)).slice(0, 500)
const canPress = (el) => !el.disabled && attr(el, 'aria-disabled') !== 'true'
/** The pictures inside the open mail, each once. */
function inlinePictures(kind) {
  const out = new Map()
  for (const el of bodies(kind).flatMap((body) => all('img[originalsrc]', body))) {
    const cid = /^cid:(.+)/i.exec(attr(el, 'originalsrc').trim())
    if (cid && !/^blob:/.test(out.get(cid[1])?.src ?? '')) out.set(cid[1], el)
  }
  return out
}
const searchField = () => all('#topSearchInput,[role=search] input,input[type=search],input[role=combobox]').find((el) => shown(el) && !FIELD.to.test(attr(el, 'aria-label')))
function listBox(kind) {
  let el = rowElements(kind)[0]
  while (el && !(el.scrollHeight > el.clientHeight + 10 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement
  return el
}

return {
  facts(kind) {
    const inbox = kind === 'gmail' && all('a[href*="#inbox"]').find(shown)
    const folders = kind === 'gmail'
      ? (inbox ? [{ name: 'inbox', title: inbox.title, label: attr(inbox, 'aria-label'), text: clean(inbox.parentElement.parentElement.textContent).slice(0, 200), icon: '', selected: false }] : [])
      : treeRows().map((el) => ({
          name: attr(el, 'data-folder-name'),
          title: rowTitle(el),
          label: attr(el, 'aria-label'),
          text: ownText(el),
          icon: attr(el.querySelector('[data-icon-name]'), 'data-icon-name'),
          selected: attr(el, 'aria-selected') === 'true',
          level: Number(attr(el, 'aria-level')) || undefined,
          expanded: attr(el, 'aria-expanded') ? attr(el, 'aria-expanded') === 'true' : undefined,
          depth: (() => {
            let d = 0
            for (let p = el.parentElement; p; p = p.parentElement) if (attr(p, 'role') === 'group') d++
            return d
          })(),
        }))
    const composing = !!bodyEditor()
    const field = searchField()
    return {
      url: location.href,
      lang: document.documentElement.lang || navigator.language,
      searching: !!field && !!clean(field.value),
      tabs: all('[role=tab]').filter(shown).slice(0, 40).map((el) => ({ name: clean(el.innerText).slice(0, 60), selected: attr(el, 'aria-selected') === 'true' })),
      title: document.title,
      asksSignIn: all('input[type=password],input[type=email],input[name=loginfmt],input[name=identifier]').some(shown),
      app: folders.length > 0 || composing || rowElements(kind).length > 0,
      composing,
      folders,
    }
  },
  rows(kind) {
    return rowElements(kind).map((el) => ({
      key: keyOf(kind, el),
      label: clean(attr(el, 'aria-label')).slice(0, 500),
      selected: attr(el, 'aria-selected') === 'true',
      leaves: leaves(el).slice(0, 12),
      buttons: kind === 'gmail' ? [] : buttons(el).slice(0, 12).flatMap(names).map((s) => s.slice(0, 100)),
      ...(kind === 'gmail' ? gmailRow(el) : {}),
    }))
  },
  atTop(kind) {
    const el = listBox(kind)
    return !el || el.scrollTop < 5
  },
  /** Whether the page draws. A web mail fills its list only then, and else it looks empty or stays old. */
  paints(quick) {
    return new Promise((resolve) => {
      const late = setTimeout(() => resolve(false), quick ? 350 : 1500)
      requestAnimationFrame(() => requestAnimationFrame(() => {
        clearTimeout(late)
        resolve(true)
      }))
    })
  },
  /** What says whether the rows are all there is. */
  extent(kind) {
    return {
      busy: all('[role=progressbar],[aria-busy=true]').some(shown),
      fits: !listBox(kind),
      reading: bodies(kind).length > 0,
    }
  },
  /** A row of the tree, by its place and all that it says: a name alone also fits its neighbour. */
  pressFolder(key, how) {
    const [index, ...rest] = String(key).split('|')
    const wanted = clean(rest.join('|'))
    const says = (el) => !!el && [rowTitle(el), attr(el, 'aria-label'), ownText(el)].some((text) => clean(text) === wanted)
    const items = treeRows()
    const el = says(items[Number(index)]) ? items[Number(index)] : items.find(says)
    if (!wanted || !el) return false
    if (how === 'open') {
      press(el)
      return true
    }
    if (attr(el, 'aria-expanded') === String(how === 'expand')) return true
    const arrow = el.querySelector('button,[role=button]')
    if (arrow && arrow.closest('[role=treeitem]') === el) arrow.click()
    else {
      el.focus()
      sendKey(el, how === 'expand' ? 'ArrowRight' : 'ArrowLeft', how === 'expand' ? 39 : 37)
    }
    return true
  },
  /** One of the parts of the inbox, by the name it has in facts. */
  pressTab(name) {
    const tab = all('[role=tab]').find((el) => shown(el) && clean(el.innerText).slice(0, 60) === name)
    if (!tab) return false
    if (attr(tab, 'aria-selected') !== 'true') press(tab)
    return true
  },
  busy: () => all('[role=progressbar],[aria-busy=true]').some(shown),
  /** Whether a search is still on its way. Asked while there are no messages in the list. */
  waiting: () => all('[role=progressbar],[aria-busy=true]').some(shown) || waitingTexts().some(({ text }) => !waitedBefore.has(text)),
  /** Whether the list is a folder. What a search found belongs to none. null when there is no tree. */
  inFolder() {
    const items = all('[role=treeitem]')
    return items.length ? items.some((el) => attr(el, 'aria-selected') === 'true') : null
  },
  says: (pattern) => pieces().some(({ text }) => new RegExp(pattern, 'i').test(text)),
  /** What is there now is old: used to see that the page made something new. */
  remember(kind) {
    ;[...rowElements(kind), ...bodies(kind), ...editors()].forEach((el) => known.add(el))
  },
  renewed: (kind) => rowElements(kind).some((el) => !known.has(el)),
  /** Not one message of before is left. */
  replaced(kind) {
    const list = rowElements(kind)
    return list.length > 0 && !list.some((el) => known.has(el))
  },
  async scroll(kind, toTop) {
    const el = listBox(kind)
    if (!el) return false
    const before = el.scrollTop
    if (toTop && before === 0) return false
    const keys = () => rowElements(kind).map((row) => keyOf(kind, row))
    const old = new Set(keys())
    el.scrollTop = toTop ? 0 : before + el.clientHeight * 0.8
    if (el.scrollTop === before) return false
    // Virtual lists replace their rows after the scroll. Wait for new keys before moving again.
    await new Promise((resolve) => {
      const done = () => {
        observer.disconnect()
        clearTimeout(timer)
        resolve()
      }
      const observer = new MutationObserver(() => {
        if (keys().some((key) => !old.has(key))) done()
      })
      const timer = setTimeout(done, 200)
      observer.observe(el, { childList: true, subtree: true, attributeFilter: ['data-convid', 'data-thread-id'] })
    })
    return true
  },
  /** To the last row there is now, which makes the page load the ones after it. */
  toEnd(kind) {
    const el = listBox(kind)
    if (!el) return false
    const before = el.scrollTop
    el.scrollTop = el.scrollHeight
    return el.scrollTop !== before
  },
  /** A bit back up, so that the next step down asks the page again for more. */
  nudge(kind) {
    const el = listBox(kind)
    if (el) el.scrollTop -= el.clientHeight / 2
  },
  open(kind, id) {
    const row = find(kind, id)
    if (!row) return false
    const inner = all('*', row).filter((el) => !el.children.length && clean(el.textContent) && shown(el) && !el.closest('button,[role=button],[role=checkbox],[role=img]'))
    press(inner[1] || inner[0] || row)
    return true
  },
  message(kind, id) {
    const list = openText(kind)
    const selected = rowElements(kind).filter((el) => attr(el, 'aria-selected') === 'true')
    const heading = all('h1,h2,h3,[role=heading]').filter((el) => shown(el) && clean(el.textContent) && !el.closest('[role=tree],[role=listbox],[role=banner],[role=navigation]'))
    const title = kind === 'gmail'
      ? heading.find((el) => attr(el, 'data-legacy-thread-id') || attr(el, 'data-thread-perm-id'))
      : all('[id^=CONV_][id$=_SUBJECT]').find(shown) || heading[0]
    const senders = all('[data-message-id] [email]').filter(shown)
    const dates = all('[data-message-id] [title]').filter((el) => shown(el) && /\d[:.]\d\d/.test(el.title))
    return {
      selected: selected.length === 1 && keyOf(kind, selected[0]) === id,
      here: kind === 'gmail'
        ? (location.hash.includes(id) || (!!title && attr(title, 'data-legacy-thread-id') === id)) && list.length > 0
        : (selected.length === 1 && keyOf(kind, selected[0]) === id) || decodeURIComponent(location.href).includes(id),
      fresh: list.some((el) => !known.has(el)),
      subject: title ? clean(title.textContent) : '',
      from: senders[0] ? (attr(senders[0], 'name') || clean(senders[0].textContent)) + ' <' + attr(senders[0], 'email') + '>' : '',
      date: dates[0] ? dates[0].title : '',
      text: list.map((el) => el.innerText.replace(ICONS, '').replace(/\n{3,}/g, '\n\n').trim()).filter(Boolean).join('\n\n---\n\n').slice(0, 100000),
    }
  },
  /** Outlook can select the next row while the old body is still on screen. */
  waitMessage(kind, id, subject) {
    return new Promise((resolve) => {
      let confirm
      const ready = (message) => message.selected && message.fresh && message.text &&
        (!subject || !message.subject || message.subject === subject)
      const done = (message) => {
        observer.disconnect()
        clearTimeout(timeout)
        clearTimeout(confirm)
        resolve(message)
      }
      const check = () => {
        if (confirm) return
        const now = this.message(kind, id)
        if (!ready(now)) return
        confirm = setTimeout(() => {
          confirm = undefined
          const next = this.message(kind, id)
          if (ready(next) && next.text === now.text && !this.busy())
            done({ ...next, ...this.html(kind) })
          else if (next.text !== now.text) check()
        }, 20)
      }
      const observer = new MutationObserver(check)
      const timeout = setTimeout(() => done(null), 500)
      observer.observe(document.body, { childList: true, subtree: true, characterData: true })
      check()
    })
  },
  /** The open mail as its sender made it, as far as the page shows that. */
  html(kind) {
    const list = openText(kind)
    const html = list.map((el) => withLatePictures(el).innerHTML).join('<hr>')
    return { html: html.length < 6000000 ? html : '', draft: list.some((el) => el.isContentEditable) }
  },
  /** A button of the row itself, or one of the toolbar while only this message is selected. */
  command(kind, id, pattern, act) {
    const row = find(kind, id)
    if (kind !== 'gmail') {
      if (!row) return false
      row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      if (pressNamed(buttons(row), pattern)) return true
      const selected = rowElements(kind).filter((el) => attr(el, 'aria-selected') === 'true')
      if (selected.length !== 1 || selected[0] !== row) return false
    }
    return pressNamed(buttons().filter((el) => !el.closest('[role=option],[role=tree],[role=menu],[role=dialog]')), pattern, act)
  },
  menu(kind, id) {
    const row = find(kind, id)
    if (!row) return false
    const r = row.getBoundingClientRect()
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: r.x + 40, clientY: r.y + r.height / 2 }))
    return true
  },
  /** Whether the row of a mail has exactly this text, such as the folder it is in. null without a row. */
  rowSays(kind, id, text) {
    const row = find(kind, id)
    const same = (el) => !el.children.length && clean(el.textContent).toLowerCase() === clean(text).toLowerCase()
    return row ? all('*', row).some(same) : null
  },
  /** A button of the page itself or of the open mail, not of a message in the list. */
  button: (pattern) => pressNamed(all('button,[role=button],[role=link],[role=menuitem]').filter((el) => !el.closest('[role=option],[role=tree],[role=menu],[role=dialog],[role=document]')), pattern),
  menuCommand: (pattern) => pressNamed(all('[role=menu] [role=menuitem],[role=menu] button'), pattern),
  /** The pictures inside the open mail, and whether the page has got them yet. */
  pictures(kind, wanted) {
    const ids = new Set(JSON.parse(wanted))
    const list = [...inlinePictures(kind)]
      .filter(([cid]) => !ids.size || ids.has(cid.toLowerCase()))
      .slice(0, 100).map(([cid, el]) => ({ cid, el, ready: /^blob:/.test(el.src) }))
    const next = list.find((p) => !p.ready)
    if (next) next.el.scrollIntoView({ block: 'nearest' })
    return list.map(({ cid, ready }) => ({ cid, ready }))
  },
  /** One of them, as the page keeps it in its memory. */
  async picture(kind, cid, max) {
    const el = inlinePictures(kind).get(cid)
    if (!el || !/^blob:/.test(el.src)) return null
    const blob = await (await fetch(el.src)).blob()
    if (blob.size > Number(max)) return null
    const url = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = reject
      reader.readAsDataURL(blob)
    })
    return { type: blob.type, data: url.slice(url.indexOf(',') + 1) }
  },
  /** Opens the menu of a file of the open mail. Gives how many have that name: only one will do. */
  fileMenu(kind, name) {
    const mails = new Set(rowElements(kind))
    const named = (el) => all('*', el).some((e) => !e.children.length && (clean(e.textContent) === clean(name) || clean(attr(e, 'title')) === clean(name)))
    const hits = all('[role=listbox] [role=option]').filter((el) => !mails.has(el) && shown(el) && !el.closest('[role=search],[role=menu],[role=dialog]') && named(el))
    const menu = hits.length === 1 && all('button,[role=button]', hits[0]).find((el) => attr(el, 'aria-haspopup') && canPress(el))
    if (menu && attr(menu, 'aria-expanded') !== 'true') press(menu)
    return hits.length === 1 && !menu ? 0 : hits.length
  },
  /** What the window shows that asks for a folder. ready: a folder is chosen. */
  moveDialog(pattern) {
    const dialog = folderDialog()
    if (!dialog) return null
    const re = new RegExp(pattern, 'iu')
    const go = buttons(dialog).filter((el) => !el.closest('[role=treeitem]') && names(el).some((n) => re.test(n)))
    return {
      ready: go.length === 1 && canPress(go[0]),
      rows: folderRows(dialog).map((el) => ({
        title: folderTitle(el).slice(0, 300),
        level: Number(attr(el, 'aria-level')) || 1,
        expanded: attr(el, 'aria-expanded') ? attr(el, 'aria-expanded') === 'true' : undefined,
        disabled: attr(el, 'aria-disabled') === 'true',
        current: el.tabIndex === 0,
      })),
    }
  },
  /**
   * Chooses a folder there, or shows what is inside it. Outlook chooses the folder that gets the
   * focus, and only that. So showing must not give it, and a page that is hidden, where nothing
   * hears about the focus, has to be told.
   */
  moveRow(index, title, how) {
    const dialog = folderDialog()
    const el = dialog && folderRows(dialog)[Number(index)]
    if (!el || folderTitle(el).slice(0, 300) !== title) return false
    if (how === 'expand') {
      sendKey(el, 'ArrowRight', 39)
      return true
    }
    // A row holds the rows inside it, so press its name.
    press(el.querySelector('[title]:not(button)') || el)
    if (!document.hasFocus()) el.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }))
    return true
  },
  moveButton(pattern) {
    const dialog = folderDialog()
    return !!dialog && pressNamed(buttons(dialog).filter((el) => !el.closest('[role=treeitem]')), pattern)
  },
  /** Closes a menu that is open. */
  escape() {
    const el = all('[role=menu]').find(shown)
    if (el) sendKey(el.contains(document.activeElement) ? document.activeElement : el, 'Escape', 27)
    return !!el
  },
  search(kind, text) {
    const field = searchField()
    if (!field) return false
    rowElements(kind).forEach((el) => known.add(el))
    waitedBefore = new Set(waitingTexts().map((t) => t.text))
    press(field)
    setValue(field, text)
    sendKey(field, 'Enter', 13)
    return true
  },
  compose() {
    const body = bodyEditor()
    const subject = subjectField()
    return {
      open: !!body,
      to: recipients('to'),
      cc: recipients('cc'),
      bcc: recipients('bcc'),
      subject: subject ? subject.value : null,
      body: body ? body.innerText.slice(0, 1100000) : '',
      emails: emailsIn(document.body, body),
      sender: body ? senderIn(body) : [],
      own: body ? ownPart(body) : null,
      signed: !!body && !!body.querySelector('[id^=Signature],[id*=_Signature],.gmail_signature'),
    }
  },
  /** The signature of the page, or null when there is none (yet). Only before anything is written. */
  sign(answer) {
    const body = bodyEditor()
    const { parts, sure } = body ? pageSign(body, answer) : { parts: [] }
    if (!parts.length) return null
    return {
      text: parts.map((n) => n.nodeType === 1 ? n.innerText : n.data).join('\n').slice(0, 1100000),
      pictures: parts.reduce((n, el) => n + (el.tagName === 'IMG' ? 1 : el.nodeType === 1 ? all('img', el).length : 0), 0),
      sure,
    }
  },
  /** Takes that signature out, for the one that the person saw. */
  dropSign(answer) {
    const body = bodyEditor()
    const { parts, sure } = body ? pageSign(body, answer) : { parts: [] }
    if (!parts.length || !sure) return false
    parts.forEach((n) => n.remove())
    body.dispatchEvent(new InputEvent('input', { bubbles: true }))
    return true
  },
  setSubject(text) {
    const field = subjectField()
    if (!field) return false
    // Twice, so that a page that keeps the value itself also sees a change.
    setValue(field, text + ' ')
    setValue(field, text)
    return true
  },
  /** Puts the text at the start of the body, in the place of a version without its line breaks. */
  setBody(text) {
    const body = bodyEditor()
    if (!body) return false
    return typeAt(body, rangeOf(body, text), text)
  },
  /** Puts a text with formatting above everything, made of elements like a signature. */
  putBody(json) {
    const body = bodyEditor()
    if (!body) return false
    const text = document.createElement('div')
    text.append(...JSON.parse(json).map(makeNode))
    body.prepend(text)
    body.dispatchEvent(new InputEvent('input', { bubbles: true }))
    return true
  },
  /** A file for the mail comes in pieces, because it can be larger than one script. */
  filePiece(name, data) {
    const pieces = files.get(name) || []
    files.set(name, pieces)
    pieces.push(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)))
    return true
  },
  /** Gives the file to the mail that is open, the way a person drops or pastes one. */
  async attach(name, type, how) {
    const body = bodyEditor()
    if (!body || !files.has(name)) return false
    const items = new DataTransfer()
    items.items.add(new File(files.get(name), name, { type }))
    const last = { bubbles: true, cancelable: true, composed: true }
    body.focus()
    if (how === 'paste') {
      body.dispatchEvent(new ClipboardEvent('paste', { ...last, clipboardData: items }))
      return true
    }
    const r = body.getBoundingClientRect()
    const at = { ...last, dataTransfer: items, clientX: r.x + r.width / 2, clientY: r.y + Math.min(r.height, 200) / 2 }
    const under = () => {
      const el = document.elementFromPoint(at.clientX, at.clientY)
      return el && el !== document.documentElement ? el : body
    }
    body.dispatchEvent(new DragEvent('dragenter', at))
    body.dispatchEvent(new DragEvent('dragover', at))
    // Now the page shows where to drop it, over the text.
    await new Promise((resolve) => setTimeout(resolve, 400))
    const place = under()
    place.dispatchEvent(new DragEvent('dragenter', at))
    place.dispatchEvent(new DragEvent('dragover', at))
    place.dispatchEvent(new DragEvent('drop', at))
    return true
  },
  dropFiles: () => files.clear(),
  /**
   * Which of these names the mail shows as a file, as JSON, and whether something is still on its way.
   * What the page says about a file is no file: "We could not add report.pdf".
   */
  attached(json) {
    const body = bodyEditor()
    const form = body && formOf(body)
    if (!form) return { names: [], busy: true }
    // A label can have more words around the name. In plain text that is a sentence, such as that the
    // file could not be added, so there only the size may follow.
    const labels = (el) => [clean(attr(el, 'title')), clean(attr(el, 'aria-label'))]
    const inLabel = (text, name) => text === name || text.startsWith(name + ' ') || text.includes(' ' + name + ' ') || text.endsWith(' ' + name)
    const inText = (text, name) => text.startsWith(name) && /^(\s*\(?[\d.,]+\s?[a-z]{1,6}\)?)?$/i.test(text.slice(name.length))
    const parts = all('*', form)
      .filter((el) => el !== body && !body.contains(el) && !el.contains(body) && shown(el) && !el.closest(LIVE + ',[role=alertdialog],[role=dialog],[role=menu],[role=tooltip]') && !/^(INPUT|TEXTAREA)$/.test(el.tagName))
    const has = (name) => parts.some((el) => labels(el).some((text) => inLabel(text, name)) || (!el.children.length && inText(clean(el.textContent), name)))
    return {
      names: JSON.parse(json).filter((name) => has(clean(name))),
      busy: all('[role=progressbar],[aria-busy=true]', form).some((el) => shown(el) && !body.contains(el)),
    }
  },
  /** Puts more right below a text that is there already. */
  addBelow(text, more) {
    const body = bodyEditor()
    if (!body) return false
    const range = rangeOf(body, text)
    if (range.collapsed && text.trim()) return false
    range.collapse(false)
    return typeAt(body, range, more)
  },
  /**
   * Puts a signature with formatting below a text. It is made of elements one by one, because the page
   * takes no HTML, and a paste would lose the fonts.
   */
  addFormatted(text, json) {
    const body = bodyEditor()
    if (!body) return false
    const range = rangeOf(body, text)
    if (range.collapsed && text.trim()) return false
    const signature = document.createElement('div')
    signature.id = 'Signature'
    signature.append(...JSON.parse(json).map(makeNode))
    const space = document.createElement('div')
    space.append(document.createElement('br'))
    // Below the whole line of the text, but above an old mail that is in the same element.
    let after = range.collapsed ? null : range.endContainer
    const last = (el) => {
      for (let next = el.nextSibling; next; next = next.nextSibling) {
        if (next.nodeType === 1 ? clean(next.textContent) || next.querySelector('img,hr') || /^(HR|IMG)$/.test(next.tagName) || next.id : clean(next.data)) return false
      }
      return true
    }
    while (after && after.parentNode !== body && last(after)) after = after.parentNode
    if (after) after.after(space, signature)
    else body.prepend(space, signature)
    body.dispatchEvent(new InputEvent('input', { bubbles: true }))
    return true
  },
  /**
   * Puts a picture in the place of a line of text, the way a person pastes one: the page then sends
   * it along with the mail. False while the text is not there.
   */
  addPicture(text, name, src) {
    const body = bodyEditor()
    const range = body && lastRange(body, text)
    if (!range) return false
    const [head, data] = src.split(',')
    const type = head.slice(5).split(';')[0]
    const file = new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], name + '.' + type.split('/')[1], { type })
    const items = new DataTransfer()
    items.items.add(file)
    all('img', body).forEach((el) => known.add(el))
    typeAt(body, range, '')
    body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: items, bubbles: true, cancelable: true, composed: true }))
    return true
  },
  /** The picture that was put there last. A page that does not show loads it later. */
  sizePicture(width, name, link) {
    const body = bodyEditor()
    const picture = body && all('img', body).find((el) => !known.has(el))
    if (!picture) return false
    picture.setAttribute('width', width)
    picture.removeAttribute('height')
    picture.style.width = width + 'px'
    picture.style.height = 'auto'
    picture.style.maxWidth = '100%'
    picture.alt = name
    if (link && !picture.closest('a')) {
      const a = document.createElement('a')
      a.href = link
      picture.replaceWith(a)
      a.append(picture)
    }
    body.dispatchEvent(new InputEvent('input', { bubbles: true }))
    return true
  },
  addPeople(kind, text) {
    let field = recipientInput(kind)
    if (!field) {
      pressNamed(buttons(), '^' + kind + '$')
      return false
    }
    field.focus()
    if (field.isContentEditable) {
      getSelection().selectAllChildren(field)
      getSelection().collapseToEnd()
    }
    document.execCommand('insertText', false, text)
    sendKey(field, 'Enter', 13)
    return true
  },
  /** Presses Send once. The caller has checked the mail and never calls this twice. */
  send(pattern) {
    const byId = all('[data-testid=ComposeSendButton]').flatMap((el) => (el.tagName === 'BUTTON' ? [el] : all('button', el)))
    const byKey = buttons().filter((el) => /enter\)/i.test((attr(el, 'data-tooltip') + attr(el, 'title')).replace(ICONS, '')))
    const usable = (el) => shown(el) && !el.disabled && attr(el, 'aria-disabled') !== 'true'
    const el = [...byId, ...byKey].find(usable)
    if (el) press(el)
    return el ? true : pressNamed(buttons(), pattern)
  },
  questions: () => questions().map((el) => ({ text: questionText(el), buttons: buttons(el).map((b) => names(b)[0] || '').filter(Boolean).slice(0, 10) })),
  /** Presses a button in the window that asks exactly this. */
  answer(text, pattern) {
    const el = questions().find((q) => questionText(q) === text)
    return !!el && pressNamed(buttons(el), pattern)
  },
  save() {
    const body = bodyEditor()
    if (body) sendKey(body, 's', 83, true)
    return !!body
  },
  notices() {
    const body = bodyEditor()
    const text = document.body ? clean(document.body.innerText) : ''
    return {
      composing: !!body,
      live: all(LIVE).filter((el) => shown(el) && !(body && (body.contains(el) || el.contains(body)))).map((el) => clean(el.textContent).slice(0, 300)).filter(Boolean),
      text: text.length < 400 ? text : '',
    }
  },
}
`

export type MailCall =
  | 'facts'
  | 'paints'
  | 'rows'
  | 'busy'
  | 'waiting'
  | 'inFolder'
  | 'says'
  | 'atTop'
  | 'extent'
  | 'pressTab'
  | 'pressFolder'
  | 'remember'
  | 'renewed'
  | 'replaced'
  | 'scroll'
  | 'toEnd'
  | 'nudge'
  | 'open'
  | 'message'
  | 'waitMessage'
  | 'html'
  | 'command'
  | 'button'
  | 'menu'
  | 'menuCommand'
  | 'rowSays'
  | 'pictures'
  | 'picture'
  | 'fileMenu'
  | 'moveDialog'
  | 'moveRow'
  | 'moveButton'
  | 'escape'
  | 'search'
  | 'compose'
  | 'sign'
  | 'dropSign'
  | 'setSubject'
  | 'setBody'
  | 'addBelow'
  | 'putBody'
  | 'filePiece'
  | 'attach'
  | 'attached'
  | 'dropFiles'
  | 'addPicture'
  | 'addFormatted'
  | 'sizePicture'
  | 'addPeople'
  | 'send'
  | 'questions'
  | 'answer'
  | 'save'
  | 'notices'

const UNSAFE: Record<string, string> = {
  '<': '\\u003C',
  '>': '\\u003E',
  '/': '\\u002F',
  '\u2028': '\\u2028',
  '\u2029': '\\u2029',
}

/** A value as code. JSON has a few characters that mean something else in a script. */
const literal = (value: string | boolean): string =>
  JSON.stringify(value).replace(/[<>/\u2028\u2029]/g, (c) => UNSAFE[c] ?? c)

/** The code for one call. The library stays in the world of the page until it navigates. */
export function mailCall(name: MailCall, args: (string | boolean)[]): string {
  return `(globalThis.atriumMail ??= (() => {${LIBRARY}})()).${name}(${args.map(literal).join(', ')})`
}
