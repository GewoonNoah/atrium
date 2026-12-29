import { getClient } from '@/api/session'
import type { Attachment, Chat, Message, Outgoing } from '@/api/types'
import { imageSize } from '@/lib/files'
import { newTxnId } from '@/lib/id'
import { mapUrl } from '@/lib/location'
import { cardsText } from '@/lib/phone'
import { markFailed, omit, removeMessage, showMessage, withReaction } from './reducers'
import { conversationKeyOfChat } from './selectors'
import type { Get, Set } from './slice'
import type { Actions } from './types'

type SendingActions = Pick<
  Actions,
  | 'sendText'
  | 'sendFile'
  | 'sendSticker'
  | 'sendPoll'
  | 'sendLocation'
  | 'sendContacts'
  | 'forward'
  | 'vote'
  | 'retrySend'
  | 'undoSend'
  | 'flushHeld'
  | 'toggleBookmark'
  | 'editMessage'
  | 'deleteMessage'
  | 'toggleReaction'
  | 'setTyping'
  | 'prepareChat'
  | 'setViewing'
>

type Send = () => Promise<Message>

/** Kept until a message is delivered to the core, so a failed one can be tried again. */
const attempts = new Map<string, Send>()
const holds = new Map<string, { timer: ReturnType<typeof setTimeout>; go: () => void }>()
/** Per send the address of the file in this window, shown until the core has its own. */
const previews = new Map<string, string>()
/** Time for a picture or voice message on the screen to go over to the file of the core. */
const PREVIEW_MS = 30_000
/** Per chat the send that left last. The next one leaves after it, so they arrive in order. */
const lanes = new Map<string, Promise<unknown>>()
/** Per message how many of your reactions are on their way to the core. */
const reacting = new Map<string, number>()

/**
 * Runs send once the sends before it in the chat have reached the core, also when they failed.
 * Three photos, or a photo and then a line of text, would otherwise race each other there.
 */
function inOrder<T>(chatId: string, send: () => Promise<T>): Promise<T> {
  const before = lanes.get(chatId)
  const sending = before ? before.then(send, send) : send()
  const done = sending.catch(() => undefined)
  lanes.set(chatId, done)
  void done.then(() => {
    if (lanes.get(chatId) === done) lanes.delete(chatId)
  })
  return sending
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : 'Could not send'

const attachmentKind = (mime: string): Attachment['kind'] => {
  const major = mime.split('/')[0]
  return major === 'image' || major === 'video' || major === 'audio' ? major : 'file'
}

/** Whether a message shows this file, as its own or as the one it answers. */
const shows = (m: Message, url: string): boolean =>
  m.attachments.some((a) => a.url === url) || m.reply_to?.attachment?.url === url

/** Looks through every message in memory, so without making a text of all of them. */
function inUse({ messages, past, lightbox }: ReturnType<Get>, url: string): boolean {
  return (
    Object.values(messages).some((list) => list.some((m) => shows(m, url))) ||
    !!past?.messages.some((m) => shows(m, url)) ||
    (!!lightbox &&
      ('photo' in lightbox
        ? lightbox.photo.url === url
        : lightbox.items.some((i) => i.attachment.url === url || shows(i.message, url))))
  )
}

export function createSendingActions(set: Set, get: Get): SendingActions {
  const put = (message: Message): void => set((s) => showMessage(s, message))

  /** The message as it is on the screen now; what a button was drawn with can be older. */
  const shownNow = ({ id, chat_id }: Message): Message | undefined =>
    get().messages[chat_id]?.find((m) => m.id === id) ??
    get().past?.messages.find((m) => m.id === id)

  /** Puts the core's answer in the list, unless the news that it failed was faster. */
  const accept = (answer: Message): void => {
    const now = get().messages[answer.chat_id]?.find((m) => m.id === answer.id)
    if (answer.status !== 'pending' || now?.status !== 'failed') put(answer)
  }

  /** What is sent goes under the newest message, so that is where you are then. */
  const followSend = (chatId: string): void => {
    const key = conversationKeyOfChat(get(), chatId)
    if (key && (get().past?.key === key || get().unreadHeld === key)) get().toLatest()
  }

  /** Lets go of the file of a send, once nothing shows it any more. Until then it stays in memory. */
  const dropPreview = (txn: string): void => {
    const url = previews.get(txn)
    if (!url) return
    setTimeout(() => {
      if (inUse(get(), url)) return dropPreview(txn)
      previews.delete(txn)
      URL.revokeObjectURL(url)
    }, PREVIEW_MS)
  }

  async function attempt(chatId: string, txn: string, send: Send): Promise<void> {
    attempts.set(txn, send)
    try {
      accept(await inOrder(chatId, send))
      attempts.delete(txn)
      dropPreview(txn)
    } catch (error) {
      set((s) => ({ messages: markFailed(s.messages, chatId, txn, errorText(error)) }))
    }
  }

  function hold(txn: string): Promise<void> {
    const wait = get().prefs.undoSend * 1000
    if (wait === 0) return Promise.resolve()
    return new Promise((resolve) => {
      const go = (): void => {
        clearTimeout(holds.get(txn)?.timer)
        holds.delete(txn)
        set((s) => ({ held: omit(s.held, txn) }))
        resolve()
      }
      holds.set(txn, { timer: setTimeout(go, wait), go })
      set((s) => ({ held: { ...s.held, [txn]: Date.now() + wait } }))
    })
  }

  /** Shows a message at once and sends it, after the time to take it back. */
  async function deliver(
    chat: Chat,
    out: Partial<Outgoing>,
    partial: Partial<Message>,
    send: (out: Outgoing) => Promise<Message>,
    preview?: string,
  ): Promise<void> {
    const txn = newTxnId()
    if (preview) previews.set(txn, preview)
    const list = get().messages[chat.id] ?? []
    const answers = (m: Message): boolean => m.id === out.reply_to
    const old = get().past?.messages.find(answers)
    // A private answer quotes a message of a group.
    const quoted = out.reply_to
      ? (old ?? list.find(answers) ?? Object.values(get().messages).flat().find(answers))
      : undefined
    // An answer in a thread is not part of the timeline.
    if (!out.thread_root) followSend(chat.id)
    put({
      id: `pending:${txn}`,
      chat_id: chat.id,
      account_id: chat.account_id,
      network: chat.network,
      sender: { id: 'me', name: 'You', is_me: true },
      // Never before what it stands under, also when the clock here is behind.
      timestamp: Math.max(Date.now(), list.at(-1)?.timestamp ?? 0),
      kind: 'text',
      text: '',
      attachments: [],
      reactions: [],
      status: 'pending',
      client_txn_id: txn,
      thread_root: out.thread_root,
      reply_to: quoted && {
        id: quoted.id,
        chat_id: quoted.chat_id === chat.id ? undefined : quoted.chat_id,
        sender_name: quoted.sender.name,
        text: quoted.text,
        attachment: quoted.kind === 'view_once' ? undefined : quoted.attachments[0],
      },
      ...partial,
    })
    await hold(txn)
    await attempt(chat.id, txn, () => send({ ...out, client_txn_id: txn }))
  }

  return {
    async sendText(chatId, text, out = {}) {
      const chat = get().chats[chatId]
      const trimmed = text.trim()
      if (!chat || !trimmed) return
      await deliver(chat, out, { text: trimmed }, (o) =>
        getClient().sendMessage(chatId, {
          ...o,
          text: trimmed,
          link_card: get().prefs.linkPreviews,
        }),
      )
    },

    async sendFile(chatId, file, caption = '', out = {}, options = {}) {
      const chat = get().chats[chatId]
      if (!chat) return
      const preview = options.view_once ? '' : URL.createObjectURL(file)
      const attachment: Attachment = {
        id: newTxnId(),
        // A network without stickers gets a sticker as a picture.
        kind: options.sticker && chat.capabilities.stickers ? 'sticker' : attachmentKind(file.type),
        mime: file.type || 'application/octet-stream',
        name: file.name,
        size: file.size,
        width: options.width,
        height: options.height,
        duration_ms: options.duration_ms,
        voice: options.voice,
        gif: options.gif,
        waveform: options.waveform,
        url: preview,
      }
      // Opens once, so here it is a card right away. The core writes the same.
      const partial: Partial<Message> = options.view_once
        ? { kind: 'view_once', text: 'View-once message' }
        : { kind: 'media', text: caption, attachments: [attachment] }
      // The size of a photo is read while it is on its way, so it shows at once.
      const send = async (o: Outgoing): Promise<Message> => {
        const size = options.width ? null : await imageSize(file)
        return getClient().sendFile(chatId, file, caption, o, { ...options, ...size })
      }
      await deliver(chat, out, partial, send, preview)
    },

    async sendSticker(chatId, sticker) {
      const chat = get().chats[chatId]
      if (!chat) return
      // A network without stickers gets the sticker as a picture.
      const shown = chat.capabilities.stickers ? sticker : { ...sticker, kind: 'image' as const }
      await deliver(chat, {}, { kind: 'media', attachments: [shown] }, (o) =>
        getClient().sendMessage(chatId, { ...o, media_id: sticker.id, sticker: true }),
      )
    },

    async sendPoll(chatId, poll, out = {}) {
      const chat = get().chats[chatId]
      if (!chat) return
      const shown = {
        question: poll.question,
        options: poll.options.map((text, i) => ({
          id: String(i),
          text,
          votes: 0,
          me: false,
          voters: [],
        })),
        max_choices: poll.multiple ? poll.options.length : 1,
        total_voters: 0,
        closed: false,
      }
      // A network without polls gets a numbered list; the core writes the same text.
      const partial = chat.capabilities.polls
        ? { poll: shown }
        : {
            text: [`📊 ${poll.question}`, ...poll.options.map((o, i) => `${i + 1}. ${o}`)].join(
              '\n',
            ),
          }
      await deliver(chat, out, partial, (o) => getClient().sendPoll(chatId, { ...o, ...poll }))
    },

    async sendLocation(chatId, place) {
      const chat = get().chats[chatId]
      if (!chat) return
      // A network without locations gets a map link; the core writes the same text.
      const partial = chat.capabilities.location
        ? { location: place }
        : { text: [place.name, mapUrl(place)].filter(Boolean).join('\n') }
      await deliver(chat, {}, partial, (o) => getClient().sendLocation(chatId, { ...o, ...place }))
    },

    async sendContacts(chatId, contacts) {
      const chat = get().chats[chatId]
      if (!chat || contacts.length === 0) return
      // A network without contact files gets the names and numbers as text.
      const partial: Partial<Message> = chat.capabilities.contacts
        ? { kind: 'contact', contacts }
        : { text: cardsText(contacts) }
      await deliver(chat, {}, partial, (o) =>
        getClient().sendContacts(chatId, contacts, o.client_txn_id),
      )
    },

    async forward(message, chatIds) {
      chatIds.forEach(followSend)
      const results = await Promise.allSettled(
        chatIds.map((id) => getClient().forward(message.id, id, newTxnId())),
      )
      const failed = results.filter((r) => r.status === 'rejected')
      results.forEach((r) => r.status === 'fulfilled' && put(r.value))
      const reason = failed[0]?.reason as unknown
      if (failed.length > 0) {
        get().showToast(`Could not forward to ${failed.length}: ${errorText(reason)}`, {
          tone: 'error',
        })
      } else {
        get().showToast(
          chatIds.length === 1 ? 'Forwarded' : `Forwarded to ${chatIds.length} chats`,
          { tone: 'done' },
        )
      }
    },

    async vote(message, answers) {
      const before = message.poll
      if (!before) return
      const voted = before.options.some((o) => o.me)
      const account = get().accounts[message.account_id]
      const self = {
        id: '',
        name: 'You',
        avatar_url: account?.avatar_url,
        me: true,
        voted_at: Date.now(),
      }
      put({
        ...message,
        poll: {
          ...before,
          total_voters: before.total_voters + (answers.length > 0 ? 1 : 0) - (voted ? 1 : 0),
          options: before.options.map((o) => {
            const me = answers.includes(o.id)
            const others = o.people?.filter((p) => !p.me) ?? []
            return {
              ...o,
              me,
              votes: o.votes + Number(me) - Number(o.me),
              people: me ? [...others, self] : others,
            }
          }),
        },
      })
      try {
        put(await getClient().vote(message.id, answers))
      } catch (error) {
        put(message)
        get().showToast(errorText(error), { tone: 'error' })
      }
    },

    async retrySend(message) {
      const txn = message.client_txn_id
      const known = !message.id.startsWith('pending:')
      if (!known && !txn) return
      put({ ...message, status: 'pending', error: undefined })
      if (known) {
        // The core has it, with its file, poll or place, and sends the same message again.
        try {
          accept(await inOrder(message.chat_id, () => getClient().retry(message.id)))
        } catch (error) {
          put({ ...message, status: 'failed', error: errorText(error) })
        }
        return
      }
      if (!txn) return
      const send =
        attempts.get(txn) ??
        (() =>
          getClient().sendMessage(message.chat_id, {
            text: message.text,
            link_card: get().prefs.linkPreviews,
            reply_to: message.reply_to?.id,
            thread_root: message.thread_root,
            client_txn_id: txn,
          }))
      await attempt(message.chat_id, txn, send)
    },

    undoSend(txn) {
      const id = txn ?? [...holds.keys()].at(-1)
      const held = id ? holds.get(id) : undefined
      if (!id || !held) return false
      clearTimeout(held.timer)
      holds.delete(id)
      dropPreview(id)
      const message = Object.values(get().messages)
        .flat()
        .find((m) => m.client_txn_id === id)
      set((s) => ({
        held: omit(s.held, id),
        messages: message ? removeMessage(s.messages, message.chat_id, message.id) : s.messages,
      }))
      const key = message ? conversationKeyOfChat(get(), message.chat_id) : null
      const own = message?.kind === 'view_once' ? '' : message?.text // not the words on the card
      if (key && own && !get().drafts[key]) get().setDraft(key, own)
      return true
    },

    flushHeld() {
      for (const { go } of [...holds.values()]) go()
    },

    async toggleBookmark(message) {
      try {
        const saved = await getClient().bookmark(message.id, !message.bookmarked_at)
        put(saved)
        get().showToast(saved.bookmarked_at ? 'Saved to bookmarks' : 'Bookmark removed', {
          tone: 'done',
        })
      } catch {
        get().showToast('Could not change the bookmark', { tone: 'error' })
      }
    },

    async editMessage(message, text) {
      set({ editing: null })
      const { activeKey } = get()
      const before = shownNow(message)
      if (before) put({ ...before, text, html: undefined, edited_at: Date.now() })
      try {
        put(await getClient().editMessage(message.id, text))
      } catch (error) {
        const shown = shownNow(message)
        // Only its own words go back, not what came in meanwhile.
        if (before && shown?.text === text)
          put({ ...shown, text: before.text, html: before.html, edited_at: before.edited_at })
        get().showToast(errorText(error), { tone: 'error' })
        // Back in the field, or the new text is gone. Not over something else that is written now.
        const now = get()
        if (now.activeKey === activeKey && !now.editing && !now.replyTo)
          set({ editing: { ...message, draft: text } })
      }
    },

    async deleteMessage(message) {
      try {
        await getClient().deleteMessage(message.id)
        const gone = { ...message, deleted: true, text: '', attachments: [], reactions: [] }
        // The core knows whether it kept what the message said.
        put(
          await getClient()
            .message(message.id)
            .catch(() => gone),
        )
      } catch {
        get().showToast('Could not delete the message', { tone: 'error' })
      }
    },

    async toggleReaction(message, key) {
      const { id } = message
      const shown = shownNow(message)
      const on = !(shown ?? message).reactions.some((r) => r.key === key && r.me)
      if (shown) put(withReaction(shown, key, on))
      reacting.set(id, (reacting.get(id) ?? 0) + 1)
      /** Whether this was the last one on its way: an older answer does not know the newer ones. */
      const settled = (): boolean => {
        const left = (reacting.get(id) ?? 1) - 1
        if (left > 0) reacting.set(id, left)
        else reacting.delete(id)
        return left <= 0
      }
      try {
        // One after the other, or taking it back could reach the core before the reaction itself.
        const answer = await inOrder(`reactions:${id}`, () =>
          on ? getClient().react(id, key) : getClient().unreact(id, key),
        )
        if (settled()) put(answer)
      } catch {
        settled()
        const now = shownNow(message)
        if (shown && now) put(withReaction(now, key, !on))
        get().showToast('Could not send the reaction', { tone: 'error' })
      }
    },

    prepareChat(chatId) {
      void getClient()
        .prepare(chatId)
        .catch(() => undefined)
    },

    setTyping(chatId, typing) {
      void getClient()
        .setTyping(chatId, typing)
        .catch(() => undefined)
    },

    setViewing(chatId, viewing) {
      void getClient()
        .setViewing(chatId, viewing)
        .catch(() => undefined)
    },
  }
}
