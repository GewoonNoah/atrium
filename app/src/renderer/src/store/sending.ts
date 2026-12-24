import { getClient } from '@/api/session'
import type { Attachment, Chat, Message, Outgoing } from '@/api/types'
import { imageSize } from '@/lib/files'
import { newTxnId } from '@/lib/id'
import { mapUrl } from '@/lib/location'
import { cardsText } from '@/lib/phone'
import { markFailed, omit, removeMessage, showMessage } from './reducers'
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
/** Per chat the send that left last. The next one leaves after it, so they arrive in order. */
const lanes = new Map<string, Promise<unknown>>()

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

export function createSendingActions(set: Set, get: Get): SendingActions {
  const put = (message: Message): void => set((s) => showMessage(s, message))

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

  async function attempt(chatId: string, txn: string, send: Send): Promise<void> {
    attempts.set(txn, send)
    try {
      accept(await inOrder(chatId, send))
      attempts.delete(txn)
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
  ): Promise<void> {
    const txn = newTxnId()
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
      timestamp: Date.now(),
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
        getClient().sendMessage(chatId, { ...o, text: trimmed }),
      )
    },

    async sendFile(chatId, file, caption = '', out = {}, options = {}) {
      const chat = get().chats[chatId]
      if (!chat) return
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
        waveform: options.waveform,
        url: URL.createObjectURL(file),
      }
      // The size of a photo is read while it is on its way, so it shows at once.
      await deliver(
        chat,
        out,
        { kind: 'media', text: caption, attachments: [attachment] },
        async (o) => {
          const size = options.width ? null : await imageSize(file)
          return getClient().sendFile(chatId, file, caption, o, { ...options, ...size })
        },
      )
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
        get().showToast(chatIds.length === 1 ? 'Forwarded' : `Forwarded to ${chatIds.length} chats`)
      }
    },

    async vote(message, answers) {
      const before = message.poll
      if (!before) return
      const voted = before.options.some((o) => o.me)
      put({
        ...message,
        poll: {
          ...before,
          total_voters: before.total_voters + (answers.length > 0 ? 1 : 0) - (voted ? 1 : 0),
          options: before.options.map((o) => {
            const me = answers.includes(o.id)
            return { ...o, me, votes: o.votes + Number(me) - Number(o.me) }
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
      const message = Object.values(get().messages)
        .flat()
        .find((m) => m.client_txn_id === id)
      set((s) => ({
        held: omit(s.held, id),
        messages: message ? removeMessage(s.messages, message.chat_id, message.id) : s.messages,
      }))
      const key = message ? conversationKeyOfChat(get(), message.chat_id) : null
      if (key && message?.text && !get().drafts[key]) get().setDraft(key, message.text)
      return true
    },

    flushHeld() {
      for (const { go } of [...holds.values()]) go()
    },

    async toggleBookmark(message) {
      try {
        const saved = await getClient().bookmark(message.id, !message.bookmarked_at)
        put(saved)
        get().showToast(saved.bookmarked_at ? 'Saved to bookmarks' : 'Bookmark removed')
      } catch {
        get().showToast('Could not change the bookmark', { tone: 'error' })
      }
    },

    async editMessage(message, text) {
      set({ editing: null })
      try {
        put(await getClient().editMessage(message.id, text))
      } catch (error) {
        get().showToast(errorText(error), { tone: 'error' })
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
      const mine = message.reactions.some((r) => r.key === key && r.me)
      try {
        put(
          await (mine ? getClient().unreact(message.id, key) : getClient().react(message.id, key)),
        )
      } catch {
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
