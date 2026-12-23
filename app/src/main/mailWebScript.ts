/**
 * Runs inside the page of a web mailbox, in a world of its own: the page cannot see or change it,
 * and it has no way back to Atrium other than the answer of each call. It looks and presses like a
 * person does; it never reads cookies or storage and never calls the provider itself.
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

function key(el, name, code, ctrl) {
  const init = { key: name, code: ctrl ? 'Key' + name.toUpperCase() : name, keyCode: code, which: code, ctrlKey: !!ctrl, bubbles: true, cancelable: true, composed: true }
  el.dispatchEvent(new KeyboardEvent('keydown', init))
  if (!ctrl) el.dispatchEvent(new KeyboardEvent('keypress', init))
  el.dispatchEvent(new KeyboardEvent('keyup', init))
}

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
function pressNamed(list, pattern, act) {
  const re = new RegExp(pattern, 'iu')
  const able = list.filter((el) => shown(el) && !el.disabled && attr(el, 'aria-disabled') !== 'true')
  const el = (act && able.find((e) => attr(e, 'act') === act)) || able.find((e) => names(e).some((n) => re.test(n)))
  if (el) press(el)
  return !!el
}
const buttons = (root) => all('button,[role=button],[role=menuitem]', root)
const searchField = () => all('#topSearchInput,[role=search] input,input[type=search],input[role=combobox]').find((el) => shown(el) && !FIELD.to.test(attr(el, 'aria-label')))
function listBox(kind) {
  let el = rowElements(kind)[0]
  while (el && !(el.scrollHeight > el.clientHeight + 10 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement
  return el
}

return {
  facts(kind) {
    const own = (el) => {
      const copy = el.cloneNode(true)
      all('[role=group],[role=treeitem]', copy).forEach((e) => e.remove())
      return clean(copy.textContent).slice(0, 200)
    }
    const inbox = kind === 'gmail' && all('a[href*="#inbox"]').find(shown)
    const folders = kind === 'gmail'
      ? (inbox ? [{ name: 'inbox', title: inbox.title, label: attr(inbox, 'aria-label'), text: clean(inbox.parentElement.parentElement.textContent).slice(0, 200), icon: '', selected: false }] : [])
      : all('[role=treeitem]').slice(0, 80).map((el) => ({
          name: attr(el, 'data-folder-name'),
          title: attr(el, 'title') || attr(el.querySelector('[title]'), 'title'),
          label: attr(el, 'aria-label'),
          text: own(el),
          icon: attr(el.querySelector('[data-icon-name]'), 'data-icon-name'),
          selected: attr(el, 'aria-selected') === 'true',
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
      ...(kind === 'gmail' ? gmailRow(el) : {}),
    }))
  },
  atTop(kind) {
    const el = listBox(kind)
    return !el || el.scrollTop < 5
  },
  /** One of the parts of the inbox, by the name it has in facts. */
  openFolder(key) {
    const [index, ...rest] = String(key).split('|')
    const name = rest.join('|')
    const items = all('[role=treeitem]').slice(0, 80)
    const text = (el) => [attr(el, 'title') || attr(el.querySelector('[title]'), 'title'), attr(el, 'aria-label'), el.textContent].map(clean).join(' ')
    let el = items[Number(index)]
    if (!el || !text(el).includes(name)) el = items.find((e) => text(e).includes(name))
    if (!el) return false
    press(el)
    return true
  },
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
  scroll(kind, toTop) {
    const el = listBox(kind)
    if (!el) return false
    const before = el.scrollTop
    el.scrollTop = toTop ? 0 : before + el.clientHeight * 0.8
    return el.scrollTop !== before
  },
  open(kind, id) {
    const row = find(kind, id)
    if (!row) return false
    const inner = all('*', row).filter((el) => !el.children.length && clean(el.textContent) && shown(el) && !el.closest('button,[role=button],[role=checkbox],[role=img]'))
    press(inner[1] || inner[0] || row)
    return true
  },
  message(kind, id) {
    let list = bodies(kind)
    // A draft opens to go on writing, so its text is in the editor.
    if (!list.length && kind !== 'gmail') list = [bodyEditor()].filter(Boolean)
    const selected = rowElements(kind).filter((el) => attr(el, 'aria-selected') === 'true')
    const heading = all('h1,h2,h3,[role=heading]').filter((el) => shown(el) && clean(el.textContent) && !el.closest('[role=tree],[role=listbox],[role=banner],[role=navigation]'))
    const title = kind === 'gmail'
      ? heading.find((el) => attr(el, 'data-legacy-thread-id') || attr(el, 'data-thread-perm-id'))
      : all('[id^=CONV_][id$=_SUBJECT]').find(shown) || heading[0]
    const senders = all('[data-message-id] [email]').filter(shown)
    const dates = all('[data-message-id] [title]').filter((el) => shown(el) && /\d[:.]\d\d/.test(el.title))
    return {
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
  /** A button of the page itself or of the open mail, not of a message in the list. */
  button: (pattern) => pressNamed(all('button,[role=button],[role=link],[role=menuitem]').filter((el) => !el.closest('[role=option],[role=tree],[role=menu],[role=dialog],[role=document]')), pattern),
  menuCommand: (pattern) => pressNamed(all('[role=menu] [role=menuitem],[role=menu] button'), pattern),
  search(kind, text) {
    const field = searchField()
    if (!field) return false
    rowElements(kind).forEach((el) => known.add(el))
    waitedBefore = new Set(waitingTexts().map((t) => t.text))
    press(field)
    setValue(field, text)
    key(field, 'Enter', 13)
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
    }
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
    const wanted = text.replace(/\s+/g, '')
    const range = document.createRange()
    range.selectNodeContents(body)
    range.collapse(true)
    const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    let seen = ''
    scan: while (wanted && walk.nextNode()) {
      const data = walk.currentNode.data
      for (let i = 0; i < data.length; i += 1) {
        if (/\s/.test(data[i])) continue
        seen += data[i]
        if (!wanted.startsWith(seen)) break scan
        if (seen === wanted) {
          range.setEnd(walk.currentNode, i + 1)
          break scan
        }
      }
    }
    body.focus()
    const selection = getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    if (!range.collapsed) document.execCommand('delete')
    return document.execCommand('insertText', false, text)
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
    key(field, 'Enter', 13)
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
  save() {
    const body = bodyEditor()
    if (body) key(body, 's', 83, true)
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
  | 'rows'
  | 'busy'
  | 'waiting'
  | 'inFolder'
  | 'says'
  | 'atTop'
  | 'pressTab'
  | 'openFolder'
  | 'remember'
  | 'renewed'
  | 'replaced'
  | 'scroll'
  | 'open'
  | 'message'
  | 'command'
  | 'button'
  | 'menu'
  | 'menuCommand'
  | 'search'
  | 'compose'
  | 'setSubject'
  | 'setBody'
  | 'addPeople'
  | 'send'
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
