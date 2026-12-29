import { getClient } from '@/api/session'
import type { AgentAppCall } from '@/api/types'
import { describeSettings, parseSettings } from '@/lib/agentSettings'
import { addChatPicture, loadChatPictures } from '@/lib/chatPictures'
import { parseCalendarColor, withColor } from '@/lib/eventColor'
import { savePrefs, withChatPref, withIncognito, type ChatPrefs } from '@/lib/prefs'
import { loadOwnSounds } from '@/lib/ownSounds'
import { SOUNDS } from '@/lib/sound'
import { applyTheme } from '@/lib/theme'
import { conversationKeyOfChat } from './selectors'
import type { Get, Set } from './slice'

/**
 * What an AI agent asks of the window: settings, drafts and what is on screen are only known here.
 * The core has checked that the person allows it. The answer goes back to the core.
 */

type Data = Record<string, unknown>

const HELD_MS = 400
const CHECK_MS = 12_000

async function keyOf(get: Get, chatId: unknown): Promise<string> {
  if (typeof chatId !== 'string' || !chatId) throw new Error('chat_id is missing')
  // The window does not have every archived chat.
  if (!get().chats[chatId]) get().adoptChats([await getClient().chat(chatId)])
  const key = conversationKeyOfChat(get(), chatId)
  if (!key) throw new Error('There is no chat with this id')
  return key
}

export async function doForAgent(call: AgentAppCall, get: Get, set: Set): Promise<unknown> {
  const data: Data = call.data ?? {}
  const bridge = window.atrium
  // A browser of the person asks this, through the core, which only passes on what is meant for it.
  if (call.type.startsWith('web.')) {
    const { doForBrowser } = await import('@/lib/forBrowser')
    return doForBrowser(call.type.slice(4), data, call.id)
  }
  switch (call.type) {
    // These two come from hands-free in the core, never from an agent.
    case 'voice.ai': {
      const { askAi } = await import('@/lib/ai')
      return { text: await askAi(String(data.instruction ?? ''), String(data.text ?? '')) }
    }

    case 'voice.transcribe': {
      const { textOf } = await import('@/lib/voiceText')
      return {
        text: await textOf(
          getClient().mediaUrl(`/v1/media/${encodeURIComponent(String(data.media_id ?? ''))}`),
        ),
      }
    }

    case 'transcribe': {
      const { textForAgent } = await import('@/lib/voiceText')
      return textForAgent(String(data.message_id ?? ''))
    }

    case 'settings.get':
      await Promise.all([loadChatPictures(), loadOwnSounds()])
      return describeSettings(get().prefs, (await bridge?.getDesktopSettings?.()) ?? null)

    case 'background.add': {
      const id = await addChatPicture(await getClient().agentAppFile(call.id))
      get().setPref('chatBackground', id)
      get().showToast('Your AI agent added a chat background', {
        action: { label: 'Settings', run: () => get().openSettings() },
      })
      return { chatBackground: id }
    }

    case 'settings.set': {
      await Promise.all([loadChatPictures(), loadOwnSounds()])
      const desktop = (await bridge?.getDesktopSettings?.()) ?? null
      const change = parseSettings(data.settings, get().prefs, desktop)
      // The system can refuse these, so they go first: then nothing has changed.
      if (Object.keys(change.desktop).length > 0) await bridge?.setDesktopSettings(change.desktop)
      const before = get().prefs
      const prefs = { ...before, ...change.app }
      set({ prefs })
      savePrefs(prefs)
      if (change.app.theme) {
        applyTheme(prefs.theme)
        bridge?.setTheme(prefs.theme)
      }
      get().showToast('Your AI agent changed your settings', {
        action: { label: 'Settings', run: () => get().openSettings() },
      })
      if (prefs.uiLanguage !== before.uiLanguage) {
        get().flushHeld()
        setTimeout(() => location.reload(), HELD_MS)
      }
      const now = describeSettings(prefs, (await bridge?.getDesktopSettings?.()) ?? null)
      const names = [...Object.keys(change.app), ...Object.keys(change.desktop)]
      return Object.fromEntries(names.map((name) => [name, now[name]?.value]))
    }

    // The core has checked these calendars, and leaves out what the person does not share.
    case 'calendar.colors':
      return get().prefs.calendarColors

    case 'calendar.color': {
      const ids = Array.isArray(data.calendar_ids) ? data.calendar_ids.map(String) : []
      if (ids.length === 0) throw new Error('calendar_ids is missing')
      const color = parseCalendarColor(data.color)
      const before = get().prefs.calendarColors
      const chosen = Object.entries(before).filter(([id]) => ids.includes(id))
      get().setPref('calendarColors', withColor(before, ids, color))
      get().showToast('Your AI agent changed the colours of your calendar', {
        undo: () =>
          get().setPref('calendarColors', {
            ...withColor(get().prefs.calendarColors, ids, null),
            ...Object.fromEntries(chosen),
          }),
      })
      return get().prefs.calendarColors
    }

    case 'chat.set': {
      const key = await keyOf(get, data.chat_id)
      let chats = get().prefs.chats
      if (typeof data.read_privately === 'boolean')
        chats = withIncognito(get().prefs, key, data.read_privately)
      if (data.sound !== undefined) {
        const sound = SOUNDS.find((s) => s.id === data.sound)?.id
        if (!sound && data.sound !== 'usual') throw new Error('There is no such sound')
        const patch: ChatPrefs = { sound }
        chats = withChatPref({ ...get().prefs, chats }, key, patch)
      }
      get().setPref('chats', chats)
      const own = chats[key]
      return {
        chat_id: data.chat_id,
        read_privately: own?.incognito ?? get().prefs.hideReceipts,
        sound: own?.sound ?? 'usual',
      }
    }

    case 'drafts.get': {
      const ids = new Map<string, string>()
      for (const id of Object.keys(get().chats)) {
        const key = conversationKeyOfChat(get(), id)
        if (key && !ids.has(key)) ids.set(key, id)
      }
      return Object.entries(get().drafts).flatMap(([key, draft]) => {
        const id = ids.get(key)
        return id
          ? [{ chat_id: id, chat: get().chats[id]?.title, text: draft.text, saved_at: draft.at }]
          : []
      })
    }

    case 'drafts.set': {
      if (typeof data.text !== 'string') throw new Error('text is missing')
      const key = await keyOf(get, data.chat_id)
      const now = get().drafts[key]?.text
      if (now && now !== data.text && data.replace !== true)
        throw new Error(
          `The user has a draft in this chat already. Ask before you replace it. It says: ${now}`,
        )
      get().setDraft(key, data.text)
      return { chat_id: data.chat_id, text: data.text }
    }

    case 'open': {
      await keyOf(get, data.chat_id)
      const chatId = data.chat_id as string
      if (typeof data.message_id === 'string' && data.message_id)
        await get().openMessage({ id: data.message_id, chat_id: chatId })
      else get().openChat(chatId)
      return { ok: true }
    }

    case 'update.get':
    case 'update.check': {
      if (!bridge?.getUpdateState) throw new Error('Updates only work in the desktop app')
      // Downloading can take minutes; the state then says how far it is.
      if (call.type === 'update.check')
        await Promise.race([
          bridge.checkForUpdate(),
          new Promise((done) => setTimeout(done, CHECK_MS)),
        ])
      return { version: await bridge.getAppVersion(), update: await bridge.getUpdateState() }
    }

    case 'update.install': {
      if (!bridge?.getUpdateState) throw new Error('Updates only work in the desktop app')
      const state = await bridge.getUpdateState()
      if (state.status !== 'ready')
        throw new Error(`There is no update ready to install (status: ${state.status})`)
      get().flushHeld()
      // After the answer: installing closes Atrium.
      setTimeout(() => void bridge.installUpdate(), HELD_MS)
      return { installing: state.version }
    }
  }
  throw new Error('This version of Atrium cannot do that')
}

/** Does what the agent asks and tells the core how it went. */
export async function answerAgentApp(call: AgentAppCall, get: Get, set: Set): Promise<void> {
  if (Date.now() > call.until) return // nobody waits for it any more
  let answer: { result?: unknown; error?: string }
  try {
    answer = { result: await doForAgent(call, get, set) }
  } catch (error) {
    answer = { error: (error instanceof Error && error.message) || 'That did not work' }
  }
  await getClient()
    .answerAgentApp(call.id, answer)
    .catch(() => undefined)
}
