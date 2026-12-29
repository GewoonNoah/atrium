/**
 * Outlook gets its mail in a worker, which hands it to the page in messages. This looks along while
 * the page takes them: it sees the lists and the mails that Outlook loaded for itself. It asks for
 * nothing, changes nothing and keeps nothing else of what comes by. In the same way it sees the photos
 * of people, which the page itself gets with fetch from an address with their email address in it.
 *
 * Unlike the script in mailWebScript.ts this runs in the world of the page, because only there the
 * messages can be seen. So what it gives is from a stranger: util/mailWebData.ts checks all of it,
 * and without it the page itself is read, as in every other web mail.
 *
 * Plain JavaScript in a string, because the main process has no types for a page.
 */
const NAME = '__atriumMailTap'

export const TAP = String.raw`(() => {
  if (window.${NAME}) return
  const LISTS = 60
  const TALKS = 30
  const LONG = 6000000
  const PHOTOS = 100
  const PHOTO = 150000
  let lists = []
  const talks = new Map()
  const seen = new WeakSet()
  const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '')
  const person = (p) => {
    const box = (p && p.Mailbox) || p || {}
    return { name: text(box.Name, 300), email: box.RoutingType && box.RoutingType !== 'SMTP' ? '' : text(box.EmailAddress, 320) }
  }
  const people = (list) => (Array.isArray(list) ? list.slice(0, 200).map(person) : [])
  const row = (n) => ({
    key: text(n.ConversationId && n.ConversationId.Id, 2048),
    names: Array.isArray(n.UniqueSenders) ? n.UniqueSenders.slice(0, 10).map((s) => text(s, 300)) : [],
    last: person(n.LastSender),
    subject: text(n.ConversationTopic, 1000),
    snippet: text(n.Preview, 1000),
    date: text(n.LastDeliveryTime, 40),
    unread: Number(n.UnreadCount) || 0,
    files: n.HasAttachments === true,
    starred: 'FlagStatus' in n ? n.FlagStatus === 'Flagged' : undefined,
  })
  const list = (data) => {
    const rows = data.edges.map((e) => row((e && e.node) || {}))
    const folder = data.folderId && data.folderId.Id ? data.folderId.Id : data.folderId
    const next = { folder: text(folder, 1000), end: Number(data.indexedOffset) || 0, total: Number(data.totalConversationRowsInView), rows }
    const last = lists[lists.length - 1]
    // Every message comes twice.
    if (last && JSON.stringify({ ...last, at: 0 }) === JSON.stringify({ ...next, at: 0 })) return
    lists.push({ ...next, at: Date.now() })
    if (lists.length > LISTS) lists = lists.slice(-LISTS)
  }
  const item = (i) => ({
    id: text((i.ItemId && i.ItemId.Id) || i.id, 1000),
    from: person(i.From || i.Sender),
    to: people(i.ToRecipients),
    cc: people(i.CcRecipients),
    date: text(i.DateTimeReceived || i.DateTimeSent, 40),
    subject: text(i.Subject, 1000),
    snippet: text(i.Preview, 1000),
    html: i.UniqueBody && typeof i.UniqueBody.Value === 'string' && i.UniqueBody.Value.length < LONG ? i.UniqueBody.Value : '',
    draft: i.IsDraft === true,
    unread: i.IsRead === false,
    // Outlook says no when there are only pictures in the text.
    attached: i.HasAttachments !== false,
    files: (Array.isArray(i.Attachments) ? i.Attachments : []).slice(0, 100).filter((a) => a && a.IsInline !== true)
      .map((a) => ({ name: text(a.Name, 300), type: text(a.ContentType, 200), size: Number(a.Size) || 0 })),
  })
  const talk = (data) => {
    const items = data.conversationNodes.edges.flatMap((e) => (e && e.node && Array.isArray(e.node.Items) ? e.node.Items : []))
    const first = items.find((i) => i && i.ConversationId && i.ConversationId.Id)
    if (!first) return
    const key = text(first.ConversationId.Id, 2048)
    const old = talks.get(key)
    const known = new Map((old ? old.items : []).map((i) => [i.id, i]))
    const now = items.filter(Boolean).map(item)
    // Now and then only a part comes, without the text that was there before.
    for (const i of now) if (!i.html && known.has(i.id)) i.html = known.get(i.id).html
    talks.delete(key)
    talks.set(key, { at: Date.now(), items: now })
    if (talks.size > TALKS) talks.delete(talks.keys().next().value)
  }
  const look = (message) => {
    if (!message || !Array.isArray(message.argumentList)) return
    for (const a of message.argumentList) {
      const data = a && a.value && a.value.data
      if (!data || typeof data !== 'object') continue
      if (data.conversationRows && Array.isArray(data.conversationRows.edges)) list(data.conversationRows)
      const c = data.conversation
      if (c && c.conversationNodes && Array.isArray(c.conversationNodes.edges)) talk(c)
    }
  }
  const photos = new Map()
  const personIn = (asked) => {
    const { pathname } = new URL(typeof asked === 'string' ? asked : asked.url || String(asked), location.href)
    const found = /\/imageB2\/v1\.0\/users\/([^/]+)\/image\//i.exec(pathname) || /\/people\/SMTP:([^/]+)\/[^/]*photo/i.exec(pathname)
    const email = found ? decodeURIComponent(found[1]).toLowerCase() : ''
    return email.includes('@') ? email : ''
  }
  const photo = async (email, answer) => {
    let data = ''
    if (answer.ok) {
      const bytes = new Uint8Array(await answer.arrayBuffer())
      // Outlook takes less than this for no photo too.
      if (bytes.length < 100 || bytes.length > PHOTO) return
      let raw = ''
      for (const b of bytes) raw += String.fromCharCode(b)
      data = btoa(raw)
    } else if (answer.status !== 404) return
    photos.delete(email)
    photos.set(email, data)
    if (photos.size > PHOTOS) photos.delete(photos.keys().next().value)
  }
  const ask = window.fetch
  if (typeof ask === 'function') {
    window.fetch = function (...args) {
      const answer = ask.apply(this, args)
      try {
        const email = personIn(args[0])
        // Before the page reads it: afterwards there is nothing left to copy.
        if (email) answer.then((r) => photo(email, r.clone())).catch(() => {})
      } catch { /* an address that Atrium does not know */ }
      return answer
    }
  }
  const own = Object.getOwnPropertyDescriptor(MessageEvent.prototype, 'data')
  if (own && own.get) Object.defineProperty(MessageEvent.prototype, 'data', {
    ...own,
    get() {
      const value = own.get.call(this)
      if (!seen.has(this)) {
        seen.add(this)
        try { look(value) } catch { /* another shape than Atrium knows */ }
      }
      return value
    },
  })
  Object.defineProperty(window, '${NAME}', {
    value: {
      photos: () => {
        const all = [...photos].map(([email, data]) => ({ email, data }))
        photos.clear()
        return all
      },
      lists: () => { const all = lists; lists = []; return all },
      talk: (key, after) => {
        const found = talks.get(key)
        return found && found.at > after ? found : null
      },
    },
  })
})()`

/** The lists that came since the last time. */
export const TAKE_LISTS = `window.${NAME} ? window.${NAME}.lists() : null`

/** The photos of people that came since the last time. */
export const TAKE_PHOTOS = `window.${NAME} ? window.${NAME}.photos() : null`

/** The mails of one conversation, when Outlook has loaded them later than `after`. */
export const takeTalk = (key: string, after: number): string =>
  `window.${NAME} ? window.${NAME}.talk(${JSON.stringify(key).replace(/[<\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}, ${Number(after)}) : null`
