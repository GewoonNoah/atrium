import { AccountAvatar } from '@/components/AccountAvatar'
import { AccountTag } from '@/components/AccountTag'
import { accountLabel, otherWays, sharesNetwork, viaName, type OtherWay } from '@/lib/accounts'
import {
  Bold,
  Camera,
  Check,
  ChevronDown,
  Code,
  CalendarClock,
  Image as ImageIcon,
  Italic,
  MapPin,
  Mic,
  Paperclip,
  Plus,
  SendHorizontal,
  Smile,
  Strikethrough,
  User,
  Vote,
  X,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { getClient } from '@/api/session'
import type { Chat, Mention, Message } from '@/api/types'
import { useNetwork } from '@/components/NetworkBadge'
import { Popover } from '@/components/Popover'
import { useFileDrop } from '@/hooks/useFileDrop'
import { usePhone } from '@/hooks/useNarrow'
import { loadEmoji, shortcodesFor, type EmojiData } from '@/lib/emoji'
import { imageSize } from '@/lib/files'
import { comboOf, keysOf, showCombo } from '@/lib/hotkeys'
import { completeSmiley } from '@/lib/quick'
import { openedByKeyboard } from '@/lib/navIntent'
import { isTouch } from '@/lib/screen'
import { movedTo } from '@/lib/moved'
import type { Conversation } from '@/lib/merge'
import { privacyOf } from '@/lib/prefs'
import { useRecorder, type Recording } from '@/lib/recorder'
import { useStore } from '@/store'
import { showPlace } from './sync/elsewhere'
import { Floating } from './thread-parts/Floating'
import { firstName } from './thread-parts/format'
import { useMembers } from './thread-parts/hooks'
import {
  GateBar,
  micMessage,
  PendingFiles,
  RecordingBar,
  ScheduledStrip,
  type PendingFile,
} from './thread-parts/ComposerParts'
import { PickerPanel } from './thread-parts/PickerPanel'
import { STICKER_SIZE, stickerFile, type PackSticker } from './thread-parts/stickerPack'
import { SuggestList, type Suggestion } from './thread-parts/SuggestList'
import { useWriteHelp } from './thread-parts/WriteHelp'
import {
  completeShortcode,
  findTrigger,
  insertText,
  MARKERS,
  toggleMarker,
} from './thread-parts/typing'

interface Props {
  conversation: Conversation
  chat: Chat
  messages: Message[]
  canSwitch: boolean
  onSwitch: (chatId: string) => void
}

const TYPING_REPEAT_MS = 4000
const TYPING_IDLE_MS = 5000

const FORMATS = [
  { key: 'b', label: 'Bold', icon: Bold, combo: 'mod+b' },
  { key: 'i', label: 'Italic', icon: Italic, combo: 'mod+i' },
  { key: 'x', label: 'Strikethrough', icon: Strikethrough, combo: 'mod+shift+x' },
  { key: 'e', label: 'Code', icon: Code, combo: 'mod+e' },
]

let fileId = 0

// Whether the last thing the user did was press a key: after archiving by keyboard the next
// conversation must not pull the cursor into its composer.
let lastWasKeyboard = false
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', () => (lastWasKeyboard = true), true)
  window.addEventListener('pointerdown', () => (lastWasKeyboard = false), true)
}

/** Sends "typing" at most every few seconds, and an explicit stop when it ends. */
function useTypingSignal(chat: Chat, allowed: boolean): { note: () => void; stop: () => void } {
  const current = useRef<{ at: number; timer?: ReturnType<typeof setTimeout> } | null>(null)
  const { id } = chat
  const enabled = chat.capabilities.typing && allowed

  const stop = useCallback(() => {
    if (!current.current) return
    clearTimeout(current.current.timer)
    current.current = null
    useStore.getState().setTyping(id, false)
  }, [id])

  const note = useCallback(() => {
    if (!enabled) return
    const now = Date.now()
    if (!current.current || now - current.current.at > TYPING_REPEAT_MS) {
      clearTimeout(current.current?.timer)
      current.current = { at: now }
      useStore.getState().setTyping(id, true)
    }
    clearTimeout(current.current.timer)
    current.current.timer = setTimeout(stop, TYPING_IDLE_MS)
  }, [id, enabled, stop])

  useEffect(() => stop, [stop])
  return { note, stop }
}

/** Not for a chat you only pass on the way to another. */
const PREPARE_MS = 400

/** Gets an open chat ready for sending: the first message then does not wait for the network. */
function usePrepared(chatId: string): void {
  useEffect(() => {
    const prepare = (): void => {
      if (document.visibilityState === 'visible') useStore.getState().prepareChat(chatId)
    }
    const timer = setTimeout(prepare, PREPARE_MS)
    // Back after a while, perhaps on another Wi-Fi: the connection may be gone.
    window.addEventListener('focus', prepare)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', prepare)
    }
  }, [chatId])
}

/** Decides whether there is a composer at all; the actual one lives in `Writer`. */
export function Composer(props: Props) {
  const { chat, conversation } = props
  const network = useNetwork(chat.network)
  const account = useStore((s) => s.accounts[chat.account_id])
  const { changeChat, removeChat, openSettings, archive } = useStore.getState()
  const signedOut = account?.state === 'logged_out' || account?.state === 'bad_credentials'
  const closed = !!chat.request || !!chat.read_only || !!chat.blocked || !account || signedOut
  const refused = useStore((s) => closed && s.dropped?.key === conversation.key)
  useEffect(() => {
    if (!refused) return
    useStore.setState({ dropped: null })
    useStore.getState().showToast('You cannot send files in this chat now', { tone: 'error' })
  }, [refused])

  if (chat.request) {
    const decline = (): void => {
      if (chat.capabilities.delete_chat) {
        void removeChat(getClient().deleteChat(chat.id), chat.id, 'Request declined')
      } else if (chat.capabilities.block) {
        void changeChat(getClient().block(chat.id, true), `${conversation.title} is blocked`)
      } else {
        archive(conversation.key)
      }
    }
    const declineLabel = chat.capabilities.delete_chat
      ? 'Decline'
      : chat.capabilities.block
        ? 'Block'
        : 'Not now'
    return (
      <GateBar
        text={
          chat.capabilities.delete_chat
            ? `${conversation.title} is not in your contacts yet. Accept to reply, or decline it.`
            : chat.capabilities.block
              ? `${conversation.title} is not in your contacts yet. Accept to reply, or block it.`
              : `${conversation.title} is not in your contacts yet. Accept to reply, or archive this chat.`
        }
        actions={[
          {
            label: 'Accept',
            primary: true,
            run: () => void changeChat(getClient().acceptRequest(chat.id), 'Request accepted'),
          },
          { label: declineLabel, run: decline },
        ]}
      />
    )
  }
  if (chat.read_only) {
    return <GateBar text="Only admins can send messages here." actions={[]} />
  }
  if (chat.blocked) {
    return (
      <GateBar
        text={`You blocked ${conversation.title}. Unblock to write again.`}
        actions={[
          {
            label: 'Unblock',
            run: () => void changeChat(getClient().block(chat.id, false), 'Unblocked'),
          },
        ]}
      />
    )
  }
  if (!account) {
    return (
      <GateBar
        text={`This chat belongs to an account that was removed from Atrium.`}
        actions={[]}
      />
    )
  }
  const place = movedTo(account)
  if (place) {
    return (
      <GateBar
        text={`This account works in “${place}” now. The chats here are from before it moved.`}
        actions={[{ label: 'Show these chats', primary: true, run: () => void showPlace(place) }]}
      />
    )
  }
  if (signedOut) {
    return (
      <GateBar
        text={`You are signed out of ${network.name}, so you cannot reply here.`}
        actions={[{ label: 'Sign in again', primary: true, run: () => openSettings('accounts') }]}
      />
    )
  }
  return <Writer {...props} />
}

function Writer({ conversation, chat, messages, canSwitch, onSwitch }: Props) {
  const { key } = conversation
  const [text, setText] = useState(() => useStore.getState().drafts[key]?.text ?? '')
  const [caret, setCaret] = useState(0)
  const [files, setFiles] = useState<PendingFile[]>([])
  const [mentions, setMentions] = useState<Mention[]>([])
  const [recording, setRecording] = useState<Recording | null>(null)
  const [note, setNote] = useState('')
  const [picker, setPicker] = useState(false)
  const [pick, setPick] = useState(0)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [emojiData, setEmojiData] = useState<EmojiData | null>(null)
  const editing = useStore((s) => s.editing)
  const replyTo = useStore((s) => s.replyTo)
  const storeDraft = useStore((s) => s.drafts[key]?.text)
  const snippets = useStore((s) => s.prefs.snippets)
  const hotkeys = useStore((s) => s.prefs.hotkeys)
  const enterSends = useStore((s) => s.prefs.enterSends)
  const formatBar = useStore((s) => s.prefs.formatBar)
  const spellcheck = useStore((s) => s.prefs.spellcheck)
  const smileys = useStore((s) => s.prefs.smileys)
  /** Text in the field is selected, so there is something to format. */
  const [marked, setMarked] = useState(false)
  const typingAllowed = useStore((s) => privacyOf(s.prefs, key).typing)
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const anyPicker = useRef<HTMLInputElement>(null)
  const mediaPicker = useRef<HTMLInputElement>(null)
  const cameraPicker = useRef<HTMLInputElement>(null)
  const emojiButton = useRef<HTMLButtonElement>(null)
  const network = useNetwork(chat.network)
  // "WhatsApp · Work" when there are several WhatsApp accounts: which one this goes out from.
  const via = useStore((s) => viaName(s.accounts, chat.account_id, network.name))
  const typing = useTypingSignal(chat, typingAllowed)
  usePrepared(chat.id)
  const recorder = useRecorder()
  const {
    sendText,
    sendFile,
    sendSticker,
    editMessage,
    setEditing,
    setReplyTo,
    setDraft,
    showToast,
  } = useStore.getState()

  const caps = chat.capabilities
  const isGroup = chat.kind !== 'dm'
  const members = useMembers(chat.id, isGroup && !editing)
  const maxLength = caps.max_text_length ?? 0
  const over = maxLength > 0 ? [...text].length - maxLength : 0
  const hasContent = text.trim() !== '' || files.length > 0
  const canSend = over <= 0 && hasContent
  // A network without voice messages gets the recording as an audio file.
  const canRecord = caps.attachments && !editing && typeof MediaRecorder !== 'undefined'
  const merged = conversation.chats.length > 1 && canSwitch && !editing
  const accounts = useStore((s) => s.accounts)
  const contact = useStore((s) => s.contacts[conversation.contactId ?? ''])
  const others = useMemo(
    () => (canSwitch && !editing ? otherWays(conversation.chats, contact, accounts) : []),
    [canSwitch, editing, conversation.chats, contact, accounts],
  )
  const [starting, setStarting] = useState(false)
  /** The first message from another account of yours: makes the chat, which then joins this one. */
  const startVia = async ({ account, personId }: OtherWay): Promise<void> => {
    if (starting) return
    setStarting(true)
    try {
      const made = await getClient().startChat(account.id, personId)
      useStore.getState().adoptChats([made])
      if (replyTo) setReplyTo(null)
      onSwitch(made.id)
      input.current?.focus()
    } catch {
      showToast('Could not start that chat', { tone: 'error' })
    } finally {
      setStarting(false)
    }
  }

  // A reply belongs to the network it quotes.
  useEffect(() => {
    if (replyTo && replyTo.chat_id !== chat.id && canSwitch) onSwitch(replyTo.chat_id)
  }, [replyTo, chat.id, canSwitch, onSwitch])

  // Opening a conversation with the mouse puts the cursor in the field; with the keyboard it does
  // not, and with a finger the on-screen keyboard would cover what you came to read.
  useEffect(() => {
    if (!lastWasKeyboard && !openedByKeyboard() && !isTouch())
      input.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    if (replyTo || editing) input.current?.focus({ preventScroll: true })
  }, [replyTo, editing])

  // Editing borrows the composer; the draft comes back afterwards.
  const [editingId, setEditingId] = useState<string | null>(null)
  if ((editing?.id ?? null) !== editingId) {
    setEditingId(editing?.id ?? null)
    setText(editing ? editing.text : (useStore.getState().drafts[key]?.text ?? ''))
  }

  // A message taken back with Undo puts its text in the draft.
  useEffect(() => {
    if (storeDraft && !editing)
      setText((current) => (current === storeDraft ? current : storeDraft))
  }, [storeDraft, editing])

  const trigger = useMemo(
    () =>
      editing
        ? null
        : findTrigger(text, caret, {
            mentions: isGroup && members.length > 0,
            snippets: snippets.length > 0,
          }),
    [text, caret, editing, isGroup, members.length, snippets.length],
  )
  const triggerId = trigger ? `${trigger.kind}:${trigger.from}:${trigger.query}` : null

  useEffect(() => {
    if (trigger?.kind === 'emoji' && !emojiData) {
      void loadEmoji().then(setEmojiData, () => undefined)
    }
  }, [trigger?.kind, emojiData])

  const suggestions = useMemo<(Suggestion & { apply: () => void })[]>(() => {
    if (!trigger || dismissed === triggerId) return []
    const q = trigger.query.toLowerCase()
    const replace = (insert: string, extra?: () => void) => () => {
      const el = input.current
      if (!el) return
      insertText(el, insert, trigger.from, caret)
      extra?.()
    }
    if (trigger.kind === 'snippet') {
      return snippets
        .filter((s) => s.name.toLowerCase().includes(q))
        .sort(
          (a, b) =>
            Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q)),
        )
        .slice(0, 8)
        .map((s) => ({
          key: s.id,
          label: `/${s.name}`,
          hint: s.text.replace(/\s+/g, ' '),
          apply: replace(s.text),
        }))
    }
    if (trigger.kind === 'mention') {
      return members
        .filter(
          (p) =>
            !p.is_me &&
            p.name
              .toLowerCase()
              .split(/\s+/)
              .some((w) => w.startsWith(q)),
        )
        .slice(0, 8)
        .map((p) => ({
          key: p.id,
          label: p.name,
          hint: p.handle,
          apply: replace(`@${p.name} `, () =>
            setMentions((list) =>
              list.some((m) => m.person_id === p.id)
                ? list
                : [...list, { person_id: p.id, name: p.name }],
            ),
          ),
        }))
    }
    if (!emojiData) return []
    return shortcodesFor(emojiData, q).map((s) => ({
      key: s.code,
      label: (
        <>
          <span className="suggest-emoji">{s.emoji}</span> :{s.code}:
        </>
      ),
      apply: replace(`${s.emoji} `),
    }))
  }, [trigger, triggerId, dismissed, members, snippets, emojiData, caret])

  const showSuggest = suggestions.length > 0
  const active = Math.min(pick, Math.max(0, suggestions.length - 1))

  const change = (value: string, at: number): void => {
    let next = value
    let position = at
    if (emojiData) {
      const done = completeShortcode(emojiData, value, at)
      if (done) {
        next = done.text
        position = done.caret
        requestAnimationFrame(() => input.current?.setSelectionRange(position, position))
      }
    }
    // Only while text is added: taking a space away must not change what stands before it.
    if (smileys && next === value && value.length > text.length) {
      const done = completeSmiley(value, at)
      if (done) {
        next = done.text
        position = done.caret
        requestAnimationFrame(() => input.current?.setSelectionRange(position, position))
      }
    }
    setText(next)
    setCaret(position)
    setPick(0)
    setNote('')
    if (editing) return
    setDraft(key, next)
    if (next) typing.note()
    else typing.stop()
  }

  const addFiles = (list: Iterable<File>): void => {
    const added = [...list]
    if (added.length === 0) return
    if (!caps.attachments) {
      showToast(`${network.name} does not accept files here`, { tone: 'error' })
      return
    }
    const items = added.map((file) => ({
      id: ++fileId,
      file,
      preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
    }))
    setFiles((current) => [...current, ...items])
    for (const item of items) {
      if (!item.preview) continue
      void imageSize(item.file).then((size) => {
        if (size) setFiles((current) => current.map((f) => (f.id === item.id ? { ...f, size } : f)))
      })
    }
    input.current?.focus()
  }
  const dragging = useFileDrop(root, '.thread', addFiles)

  // Files dropped on this chat in the inbox.
  const dropped = useStore((s) => (s.dropped?.key === key ? s.dropped : null))
  const takeFiles = useRef(addFiles)
  useEffect(() => {
    takeFiles.current = addFiles
  })
  useEffect(() => {
    if (!dropped || useStore.getState().dropped !== dropped) return
    const { chatId } = dropped
    // First the right network; this runs again for it.
    if (chatId && chatId !== chat.id && canSwitch) return onSwitch(chatId)
    useStore.setState({ dropped: null })
    takeFiles.current(dropped.files)
  }, [dropped, chat.id, canSwitch, onSwitch])

  const removeFile = (item: PendingFile): void => {
    if (item.preview) URL.revokeObjectURL(item.preview)
    setFiles((current) => current.filter((f) => f.id !== item.id))
  }
  const moveFile = (item: PendingFile, delta: -1 | 1): void =>
    setFiles((current) => {
      const i = current.findIndex((f) => f.id === item.id)
      const j = i + delta
      if (i < 0 || j < 0 || j >= current.length) return current
      const next = [...current]
      ;[next[i], next[j]] = [next[j] as PendingFile, next[i] as PendingFile]
      return next
    })

  const keptMentions = (): Mention[] => mentions.filter((m) => text.includes(`@${m.name}`))

  const submit = (): void => {
    if (!canSend) return
    typing.stop()
    if (editing) {
      const next = text.trim()
      if (next && next !== editing.text) void editMessage(editing, next)
      else setEditing(null)
      return
    }
    const out = { reply_to: replyTo?.id, mentions: keptMentions() }
    if (files.length > 0) {
      const queue = files
      queue.forEach((item, i) => {
        if (item.preview) URL.revokeObjectURL(item.preview)
        void sendFile(chat.id, item.file, i === 0 ? text.trim() : '', i === 0 ? out : {}, item.size)
      })
      setFiles([])
    } else {
      void sendText(chat.id, text, out)
    }
    setText('')
    setMentions([])
    setDraft(key, '')
    setReplyTo(null)
  }

  const editLast = (): boolean => {
    const last = messages.findLast(
      (m) =>
        m.sender.is_me && !m.deleted && m.text && m.status !== 'pending' && m.status !== 'failed',
    )
    const target = conversation.chats.find((c) => c.id === last?.chat_id)?.capabilities
    if (!last || !target?.edit) return false
    setEditing(last)
    return true
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing) return
    const mod = event.ctrlKey || event.metaKey
    if (showSuggest) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const step = event.key === 'ArrowDown' ? 1 : -1
        setPick((active + step + suggestions.length) % suggestions.length)
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        suggestions[active]?.apply()
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setDismissed(triggerId)
        return
      }
    }
    if (mod && !event.altKey) {
      const marker = MARKERS[event.key.toLowerCase()]
      const wants =
        (event.key.toLowerCase() === 'b' || event.key.toLowerCase() === 'i') && !event.shiftKey
          ? true
          : event.key.toLowerCase() === 'x' && event.shiftKey
            ? true
            : event.key.toLowerCase() === 'e' && !event.shiftKey
      if (marker && wants) {
        event.preventDefault()
        toggleMarker(event.currentTarget, marker)
        return
      }
    }
    if (event.key === 'Enter') {
      // An on-screen keyboard has no Shift+Enter, so there Enter starts a line and the button sends.
      const newLine = enterSends === 'mod' || isTouch()
      // Ctrl, Shift and Enter together is the shortcut for sending later.
      if (event.shiftKey || (newLine && !mod)) return
      event.preventDefault()
      submit()
    } else if (event.key === 'ArrowUp' && text === '' && !editing) {
      if (editLast()) event.preventDefault()
    } else if (event.key === 'Escape') {
      if (editing || replyTo) {
        event.stopPropagation()
        setReplyTo(null) // also ends editing
      } else {
        // The shortcut hook goes on: it closes the side panel or else the chat.
        event.currentTarget.blur()
      }
    }
  }

  const insert = (emoji: string): void => {
    const el = input.current
    if (el) insertText(el, emoji)
  }

  const sendPackSticker = async (sticker: PackSticker): Promise<void> => {
    try {
      const file = await stickerFile(sticker)
      void sendFile(
        chat.id,
        file,
        '',
        { reply_to: replyTo?.id },
        { sticker: true, width: STICKER_SIZE, height: STICKER_SIZE },
      )
      setReplyTo(null)
    } catch {
      showToast('Could not send the sticker', { tone: 'error' })
    }
  }

  const sendGif = (file: File, size: { width: number; height: number }): void => {
    setPicker(false)
    void sendFile(chat.id, file, '', { reply_to: replyTo?.id }, size)
    setReplyTo(null)
  }

  // Voice messages
  const startRecording = async (): Promise<void> => {
    setNote('')
    setRecording(null)
    try {
      await recorder.start()
    } catch (error) {
      setNote(micMessage(error))
    }
  }
  const stopRecording = async (): Promise<void> => {
    const result = await recorder.stop()
    if (result) setRecording(result)
    else setNote('That was too short. Record a little longer and try again.')
  }
  const cancelRecording = (): void => {
    recorder.cancel()
    setRecording(null)
    input.current?.focus()
  }
  const sendRecording = (): void => {
    if (!recording) return
    void sendFile(
      chat.id,
      recording.file,
      '',
      { reply_to: replyTo?.id },
      { voice: caps.voice, duration_ms: recording.durationMs, waveform: recording.waveform },
    )
    setRecording(null)
    setReplyTo(null)
  }
  const voiceMode = recorder.active || recording !== null

  // Shortcuts that belong to writing.
  const attachKey = keysOf('attach', hotkeys)
  const voiceKey = keysOf('voice', hotkeys)
  const emojiKeys = showCombo(keysOf('emoji', hotkeys))
  const toggleVoice = useRef<() => void>(() => undefined)
  const sendLater = useRef<() => void>(() => undefined)
  useEffect(() => {
    sendLater.current = () => {
      if (editing || voiceMode) return
      if (files.length > 0) showToast('Files cannot be sent later')
      else if (text.trim()) schedule()
      else showToast('Write a message first')
    }
    toggleVoice.current = () => {
      if (recorder.active) void stopRecording()
      else if (!recording) void startRecording()
    }
  })
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const combo = comboOf(event)
      if (!combo) return
      if (combo === attachKey && caps.attachments && !editing) {
        event.preventDefault()
        anyPicker.current?.click()
      } else if (combo === voiceKey && canRecord) {
        event.preventDefault()
        toggleVoice.current()
      }
    }
    const onAttach = (): void => {
      if (caps.attachments && !editing) anyPicker.current?.click()
    }
    const onVoice = (): void => {
      if (canRecord) toggleVoice.current()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('atrium:attach', onAttach)
    window.addEventListener('atrium:voice', onVoice)
    const onEmoji = (): void => setPicker((open) => !open)
    const onSchedule = (): void => sendLater.current()
    window.addEventListener('atrium:emoji', onEmoji)
    window.addEventListener('atrium:schedule', onSchedule)
    return () => {
      window.removeEventListener('atrium:emoji', onEmoji)
      window.removeEventListener('atrium:schedule', onSchedule)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('atrium:attach', onAttach)
      window.removeEventListener('atrium:voice', onVoice)
    }
  }, [attachKey, voiceKey, caps.attachments, canRecord, editing])

  const help = useWriteHelp({
    text,
    messages,
    editing: !!editing,
    onText: (next) => {
      if (input.current) insertText(input.current, next, 0, input.current.value.length)
    },
  })

  const phone = usePhone()
  const touch = isTouch()
  const quoted = editing ?? replyTo
  const who = conversation.kind === 'dm' ? firstName(conversation.title) : conversation.title
  const placeholder =
    files.length > 0
      ? 'Add a caption'
      : phone
        ? 'Message' // A name does not fit between the buttons, and is above the chat already.
        : merged || via !== network.name
          ? `Message ${who} via ${via}`
          : `Message ${who}`

  return (
    <div className="composer-wrap" ref={root}>
      {dragging && <div className="drop-hint">Drop to send via {via}</div>}
      <ScheduledStrip chatIds={conversation.chatIds} />
      {note && (
        <p className="composer-note" role="alert">
          {note}
          <button
            type="button"
            className="mini-btn"
            aria-label="Dismiss"
            onClick={() => setNote('')}
          >
            <X size={13} />
          </button>
        </p>
      )}
      <form
        className="composer"
        data-unsent={files.length > 0 || voiceMode || undefined}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {showSuggest && (
          <SuggestList
            items={suggestions}
            index={active}
            title={
              trigger?.kind === 'mention'
                ? 'People to mention'
                : trigger?.kind === 'snippet'
                  ? 'Snippets'
                  : 'Emoji'
            }
            onPick={(i) => suggestions[i]?.apply()}
            onHover={setPick}
          />
        )}
        {quoted && (
          <div className="composer-context">
            <span className="truncate">
              <b>
                {editing
                  ? 'Editing'
                  : `Replying to ${replyTo?.sender.is_me ? 'yourself' : replyTo?.sender.name}`}
              </b>{' '}
              {quoted.text || 'Attachment'}
            </span>
            <button
              type="button"
              className="mini-btn"
              aria-label="Cancel"
              onClick={() => (editing ? setEditing(null) : setReplyTo(null))}
            >
              <X size={15} />
            </button>
          </div>
        )}
        {formatBar && marked && !voiceMode && (
          <div className="format-bar" role="toolbar" aria-label="Formatting">
            {FORMATS.map(({ key: k, label, icon: Icon, combo }) => (
              <button
                key={k}
                type="button"
                className="mini-btn"
                aria-label={label}
                title={`${label} (${showCombo(combo)})`}
                // The text stays selected: the button never takes the focus.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  if (input.current) toggleMarker(input.current, MARKERS[k] ?? '')
                }}
              >
                <Icon size={15} />
              </button>
            ))}
          </div>
        )}
        {!voiceMode && help.replies}
        {files.length > 0 && <PendingFiles files={files} onRemove={removeFile} onMove={moveFile} />}
        {voiceMode ? (
          <RecordingBar
            live={recorder.active ? { elapsed: recorder.elapsed, levels: recorder.levels } : null}
            recording={recording}
            onCancel={cancelRecording}
            onStop={() => void stopRecording()}
            onSend={sendRecording}
          />
        ) : (
          <div className="composer-row" data-writing={hasContent || undefined}>
            {!editing && (
              <Popover
                label="Add"
                side="top"
                align="start"
                trigger={(p) => (
                  <button
                    type="button"
                    className="tool-btn round"
                    aria-label="Add"
                    title="Add"
                    {...p}
                  >
                    <Plus size={20} />
                  </button>
                )}
              >
                {(close) => (
                  <PlusMenu
                    chat={chat}
                    canSchedule={text.trim() !== ''}
                    onMedia={() => {
                      close()
                      mediaPicker.current?.click()
                    }}
                    onFile={() => {
                      close()
                      anyPicker.current?.click()
                    }}
                    onPoll={() => {
                      close()
                      useStore.getState().openDialog({
                        type: 'poll',
                        chatId: chat.id,
                        out: { reply_to: replyTo?.id },
                      })
                    }}
                    onLocation={() => {
                      close()
                      useStore.getState().openDialog({ type: 'location', chatId: chat.id })
                    }}
                    onContact={() => {
                      close()
                      useStore.getState().openDialog({ type: 'send-contacts', chatId: chat.id })
                    }}
                    onSchedule={() => {
                      close()
                      schedule()
                    }}
                  />
                )}
              </Popover>
            )}
            <div className="composer-field">
              <textarea
                ref={input}
                rows={1}
                value={text}
                placeholder={placeholder}
                aria-label="Message"
                aria-autocomplete={showSuggest ? 'list' : undefined}
                aria-controls={showSuggest ? 'composer-suggest' : undefined}
                data-composer
                onChange={(e) => change(e.target.value, e.target.selectionStart)}
                spellCheck={spellcheck}
                onSelect={(e) => {
                  const el = e.currentTarget
                  setCaret(el.selectionStart)
                  setMarked(el.selectionStart !== el.selectionEnd)
                }}
                onKeyDown={onKeyDown}
                onBlur={() => {
                  typing.stop()
                  setMarked(false)
                }}
                onPaste={(e) => {
                  if (e.clipboardData.files.length === 0) return
                  e.preventDefault()
                  addFiles(e.clipboardData.files)
                }}
              />
              {over > 0 && <span className="composer-over">{over} too long</span>}
              {help.button}
              <button
                ref={emojiButton}
                type="button"
                className="tool-btn emoji-btn"
                aria-label="Emoji, GIFs and stickers"
                title={emojiKeys ? `Emoji (${emojiKeys})` : 'Emoji'}
                aria-expanded={picker}
                onClick={() => setPicker((o) => !o)}
              >
                <Smile size={18} />
              </button>
              {(merged || others.length > 0) && (
                <Popover
                  label="Send via"
                  side="top"
                  trigger={(p) => (
                    <button
                      type="button"
                      className="via"
                      aria-label={`Send via ${via}, change`}
                      title={`Sending via ${via}`}
                      disabled={starting}
                      {...p}
                    >
                      <AccountAvatar accountId={chat.account_id} size={24} />
                      <ChevronDown size={13} aria-hidden="true" />
                    </button>
                  )}
                >
                  {(close) => (
                    <>
                      {conversation.chats.map((c) => (
                        <ViaItem
                          key={c.id}
                          network={c.network}
                          accountId={c.account_id}
                          selected={c.id === chat.id}
                          onPick={() => {
                            close()
                            if (replyTo && replyTo.chat_id !== c.id) setReplyTo(null)
                            onSwitch(c.id)
                            input.current?.focus()
                          }}
                        />
                      ))}
                      {others.map((way) => (
                        <ViaItem
                          key={way.account.id}
                          network={way.account.network}
                          accountId={way.account.id}
                          isNew
                          onPick={() => {
                            close()
                            void startVia(way)
                          }}
                        />
                      ))}
                    </>
                  )}
                </Popover>
              )}
            </div>
            {/* Makes room for the text as soon as there is any. */}
            {caps.attachments && !editing && (
              <button
                type="button"
                className="tool-btn round photo-btn"
                aria-label={touch ? 'Take a photo' : 'Photo or video'}
                title={touch ? 'Take a photo' : 'Photo or video'}
                onClick={() => (touch ? cameraPicker : mediaPicker).current?.click()}
              >
                {touch ? <Camera size={20} /> : <ImageIcon size={18} />}
              </button>
            )}
            {!hasContent && canRecord && !editing ? (
              <button
                type="button"
                className="send mic"
                aria-label="Record a voice message"
                title="Record a voice message"
                onClick={() => void startRecording()}
              >
                <Mic size={18} />
              </button>
            ) : (
              <button
                type="submit"
                className="send"
                aria-label={editing ? 'Save' : 'Send'}
                disabled={!canSend}
              >
                {editing ? <Check size={18} /> : <SendHorizontal size={18} />}
              </button>
            )}
          </div>
        )}
        <input
          ref={anyPicker}
          type="file"
          multiple
          hidden
          tabIndex={-1}
          onChange={(e) => {
            addFiles(e.target.files ?? [])
            e.target.value = ''
          }}
        />
        <input
          ref={mediaPicker}
          type="file"
          accept="image/*,video/*"
          multiple
          hidden
          tabIndex={-1}
          onChange={(e) => {
            addFiles(e.target.files ?? [])
            e.target.value = ''
          }}
        />
        <input
          ref={cameraPicker}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          tabIndex={-1}
          onChange={(e) => {
            addFiles(e.target.files ?? [])
            e.target.value = ''
          }}
        />
      </form>
      {picker && emojiButton.current && (
        <Floating
          anchor={{ el: emojiButton.current }}
          label="Emoji, GIFs and stickers"
          className="float-picker"
          side="top"
          align="end"
          onClose={() => setPicker(false)}
        >
          <PickerPanel
            chat={chat}
            onEmoji={(emoji) => {
              setPicker(false)
              insert(emoji)
            }}
            onGif={sendGif}
            onSticker={(sticker) => {
              setPicker(false)
              void sendSticker(chat.id, sticker)
            }}
            onPackSticker={(sticker) => {
              setPicker(false)
              void sendPackSticker(sticker)
            }}
          />
        </Floating>
      )}
    </div>
  )

  function schedule(): void {
    useStore.getState().openDialog({
      type: 'schedule',
      chatId: chat.id,
      text: text.trim(),
      mentions: keptMentions(),
      onDone: () => {
        setText('')
        setMentions([])
        setDraft(key, '')
        setReplyTo(null)
      },
    })
  }
}

function PlusMenu(props: {
  chat: Chat
  canSchedule: boolean
  onMedia: () => void
  onFile: () => void
  onPoll: () => void
  onLocation: () => void
  onContact: () => void
  onSchedule: () => void
}) {
  const { chat, canSchedule } = props
  return (
    <>
      {chat.capabilities.attachments && (
        <>
          <button type="button" className="menu-item" onClick={props.onMedia}>
            <ImageIcon size={15} /> Photo or video
          </button>
          <button type="button" className="menu-item" onClick={props.onFile}>
            <Paperclip size={15} /> File
          </button>
        </>
      )}
      {/* A network without polls, locations or contacts gets them as text. */}
      <button type="button" className="menu-item" onClick={props.onPoll}>
        <Vote size={15} /> Poll
        {!chat.capabilities.polls && <span className="hint">As text</span>}
      </button>
      <button type="button" className="menu-item" onClick={props.onLocation}>
        <MapPin size={15} /> Location
        {!chat.capabilities.location && <span className="hint">As a link</span>}
      </button>
      <button type="button" className="menu-item" onClick={props.onContact}>
        <User size={15} /> Contact
        {!chat.capabilities.contacts && <span className="hint">As text</span>}
      </button>
      <button
        type="button"
        className="menu-item"
        disabled={!canSchedule}
        onClick={props.onSchedule}
      >
        <CalendarClock size={15} /> Send later
        {!canSchedule && <span className="hint">Write first</span>}
      </button>
    </>
  )
}

function ViaItem(props: {
  network: string
  accountId: string
  selected?: boolean
  /** There is no chat from this account yet; picking it makes one. */
  isNew?: boolean
  onPick: () => void
}) {
  const { network, accountId, selected, isNew, onPick } = props
  const { name } = useNetwork(network)
  const account = useStore((s) => s.accounts[accountId])
  const shared = useStore((s) => sharesNetwork(s.accounts, s.accounts[accountId]))
  const handle = account?.handle
  // Without a name of its own an account is called by its handle, which the tag then shows already.
  const detail = isNew
    ? 'New chat'
    : handle && (!shared || accountLabel(account) !== handle)
      ? handle
      : null
  return (
    <button
      type="button"
      className="menu-item via-item"
      onClick={onPick}
      aria-current={selected || undefined}
    >
      <AccountAvatar accountId={accountId} size={32} />
      <span className="via-text">
        <span className="via-name">
          {name} <AccountTag accountId={accountId} />
        </span>
        {detail && <span className="via-detail truncate">{detail}</span>}
      </span>
      {selected && <Check className="menu-check" size={16} aria-label="Selected" />}
    </button>
  )
}
