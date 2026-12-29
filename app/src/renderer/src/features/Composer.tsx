import { AccountAvatar } from '@/components/AccountAvatar'
import { AccountTag } from '@/components/AccountTag'
import { accountLabel, otherWays, sharesNetwork, viaName, type OtherWay } from '@/lib/accounts'
import {
  Bold,
  Camera,
  Check,
  ChevronDown,
  Code,
  EyeOff,
  CalendarClock,
  Image as ImageIcon,
  ImagePlus,
  Italic,
  Keyboard,
  MapPin,
  Mic,
  Paperclip,
  Plus,
  SendHorizontal,
  Smile,
  Sticker,
  Strikethrough,
  User,
  Video,
  Vote,
  X,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { getClient } from '@/api/session'
import type { Chat, Mention, Message } from '@/api/types'
import { useNetwork } from '@/components/NetworkBadge'
import { Popover } from '@/components/Popover'
import { Tick } from '@/components/Tick'
import { useFileDrop } from '@/hooks/useFileDrop'
import { usePhone } from '@/hooks/useNarrow'
import { loadEmoji, shortcodesFor, type EmojiData } from '@/lib/emoji'
import { displayName, imageSize } from '@/lib/files'
import { bridgeError } from '@/lib/ai'
import { t, tcore } from '@/lib/i18n'
import { useKeepOpen } from '@/lib/busy'
import { gist } from '@/lib/moments'
import { comboOf, keysOf, showCombo } from '@/lib/hotkeys'
import { completeSmiley } from '@/lib/quick'
import { openedByKeyboard } from '@/lib/navIntent'
import { isComposing } from '@/lib/keys'
import { later } from '@/lib/later'
import { isTouch } from '@/lib/screen'
import { movedTo } from '@/lib/moved'
import type { Conversation } from '@/lib/merge'
import { privacyOf } from '@/lib/prefs'
import { useRecorder, type Recording } from '@/lib/recorder'
import { useStore } from '@/store'
import { T3CODE, useCoder } from './coder/useCoder'
import { hotkeyActions } from './commands'
import { errorMessage } from './dialogs/kit'
import { bake, type History } from './staging/edits'
import { OnceMark } from './staging/OnceMark'
import { pendingFile, release, takesOnce, type PendingFile } from './staging/pendingFile'
import { Strip } from './staging/Strip'
import { showPlace } from './sync/elsewhere'
import { AddPanel, type AddActions } from './thread-parts/AddPanel'
import { Floating } from './thread-parts/Floating'
import { firstName } from './thread-parts/format'
import { GifPanel } from './thread-parts/GifPanel'
import { useMembers } from './thread-parts/hooks'
import { useKeyboardPanel, type PanelKind } from './thread-parts/KeyboardPanel'
import {
  GateBar,
  micMessage,
  RecordingBar,
  ScheduledStrip,
  SilentNote,
} from './thread-parts/ComposerParts'
import { cleanLinks } from '@/lib/cleanLinks'
import { QuotePicture } from './thread-parts/QuotePicture'
import { keepMentions, mentionsIn, mentionsOfDraft } from './thread-parts/mentions'
import { PickerPanel } from './thread-parts/PickerPanel'
import { STICKER_SIZE, stickerFile, type PackSticker } from './thread-parts/stickerPack'
import { SuggestList, suggestId, type Suggestion } from './thread-parts/SuggestList'
import { useCompletion } from './thread-parts/useCompletion'
import { useWriteHelp } from './thread-parts/WriteHelp'
import {
  completeShortcode,
  findTrigger,
  insertText,
  MARKERS,
  toggleMarker,
} from './thread-parts/typing'

const Stage = later(() => import('./staging/Stage').then((m) => m.Stage))

interface Props {
  conversation: Conversation
  chat: Chat
  messages: Message[]
  canSwitch: boolean
  onSwitch: (chatId: string) => void
  /** Where the messages are: files that wait to be sent show there, large. */
  stage: HTMLElement | null
}

const TYPING_REPEAT_MS = 4000
const TYPING_IDLE_MS = 5000

const FORMATS = [
  { key: 'b', label: 'Bold', icon: Bold, combo: 'mod+b' },
  { key: 'i', label: 'Italic', icon: Italic, combo: 'mod+i' },
  { key: 'x', label: 'Strikethrough', icon: Strikethrough, combo: 'mod+shift+x' },
  { key: 'e', label: 'Code', icon: Code, combo: 'mod+e' },
  { key: 'hidden', label: 'Hidden text', icon: EyeOff, combo: '' },
]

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
  const coder = useCoder(chat)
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
  if (chat.network === T3CODE && (chat.read_only || coder?.control === false)) {
    return (
      <GateBar
        text={
          chat.read_only
            ? 'Atrium may only read here. Connect T3 Code again to steer the agents.'
            : 'From a browser you can only read what the agents on this computer do.'
        }
        actions={[]}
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

function Writer({ conversation, chat, messages, canSwitch, onSwitch, stage }: Props) {
  const { key } = conversation
  const [text, setText] = useState(() => useStore.getState().drafts[key]?.text ?? '')
  const [caret, setCaret] = useState(0)
  const [files, setFiles] = useState<PendingFile[]>([])
  /** The file that is shown large. The text in the field is its caption. */
  const [activeId, setActiveId] = useState<number | null>(null)
  const active = files.find((f) => f.id === activeId) ?? files[0]
  const [mentions, setMentions] = useState<Mention[]>(() => mentionsOfDraft(key, text))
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
  const [focused, setFocused] = useState(false)
  const typingAllowed = useStore((s) => s.settled && privacyOf(s.prefs, key).typing)
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const anyPicker = useRef<HTMLInputElement>(null)
  const mediaPicker = useRef<HTMLInputElement>(null)
  const cameraPicker = useRef<HTMLInputElement>(null)
  const emojiButton = useRef<HTMLButtonElement>(null)
  const ghost = useRef<HTMLDivElement>(null)
  const network = useNetwork(chat.network)
  // "WhatsApp · Work" when there are several WhatsApp accounts: which one this goes out from.
  const via = useStore((s) => viaName(s.accounts, chat.account_id, network.name))
  const typing = useTypingSignal(chat, typingAllowed)
  usePrepared(chat.id)
  const recorder = useRecorder()
  // Text stays as a draft; these do not.
  useKeepOpen(files.length > 0 || recording !== null || recorder.active)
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
    } catch (e) {
      showToast(errorMessage(e, 'Could not start that chat'), { tone: 'error' })
    } finally {
      setStarting(false)
    }
  }

  // A reply belongs to the network it quotes.
  useEffect(() => {
    if (replyTo && replyTo.chat_id !== chat.id && canSwitch) onSwitch(replyTo.chat_id)
  }, [replyTo, chat.id, canSwitch, onSwitch])

  // A conversation that opens puts the cursor in the field. Not after a shortcut such as archive,
  // so the next one keeps working (picking a chat with Enter does, see writeNext), and with a
  // finger the on-screen keyboard would cover what you came to read.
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
    setText(
      editing ? (editing.draft ?? editing.text) : (useStore.getState().drafts[key]?.text ?? ''),
    )
  }

  useEffect(() => keepMentions(key, mentions), [key, mentions])

  // A message taken back with Undo puts its text in the draft.
  useEffect(() => {
    if (!storeDraft || editing) return
    setText((current) => (current === storeDraft ? current : storeDraft))
    if (input.current?.value !== storeDraft) setMentions(mentionsOfDraft(key, storeDraft))
  }, [key, storeDraft, editing])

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
  const picked = Math.min(pick, Math.max(0, suggestions.length - 1))

  const completion = useCompletion({
    chatId: chat.id,
    text,
    messages,
    writing:
      focused &&
      !marked &&
      caret === text.length &&
      !trigger &&
      !editing &&
      files.length === 0 &&
      over <= 0 &&
      chat.network !== T3CODE,
    replyTo: replyTo?.id,
    input,
  })
  const { rest } = completion
  // In a field that is full, shows as much of it as fits under the line that is being typed.
  useLayoutEffect(() => {
    const typed = ghost.current?.firstElementChild
    const box = ghost.current?.parentElement
    if (!typed || !box || box.scrollHeight <= box.clientHeight) return
    const line = [...typed.getClientRects()].at(-1)
    if (line) box.scrollTop += line.top - box.getBoundingClientRect().top - 6
  }, [rest])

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

  const putText = (next: string): void => {
    setText(next)
    setCaret(next.length)
    setDraft(key, next)
  }
  /** The files with what is in the field now as the caption of the one that is shown. */
  const withCaption = (): PendingFile[] =>
    editing ? files : files.map((f) => (f === active ? { ...f, caption: text } : f))
  const showFile = (item: PendingFile): void => {
    if (item === active) return
    setFiles(withCaption())
    setActiveId(item.id)
    putText(item.caption)
    if (!isTouch()) input.current?.focus()
  }

  const addFiles = (list: Iterable<File>): void => {
    const added = [...list]
    if (added.length === 0) return
    if (!caps.attachments) {
      showToast(`${network.name} does not accept files here`, { tone: 'error' })
      return
    }
    const hd = files.every((f) => f.hd)
    const items = added.map((file) => ({ ...pendingFile(file), hd }))
    const [first] = items
    // What is written already is the caption of the first file; a later one starts empty.
    if (files.length > 0 && !editing) putText('')
    setFiles([...withCaption(), ...items])
    if (first) setActiveId(first.id)
    for (const item of items) {
      if (!item.preview) continue
      void imageSize(item.file).then((size) => {
        if (size) setFiles((current) => current.map((f) => (f.id === item.id ? { ...f, size } : f)))
      })
    }
    // The on-screen keyboard would cover the photo you came to look at.
    if (!isTouch()) input.current?.focus()
  }
  const dragging = useFileDrop(root, '.thread', addFiles)

  // The pictures of files that were not sent stay in memory until they are let go.
  const waiting = useRef(files)
  useEffect(() => {
    waiting.current = files
  }, [files])
  useEffect(() => () => release(waiting.current), [])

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
    release([item])
    const rest = files.filter((f) => f !== item)
    setFiles(rest)
    if (item !== active) return
    const next = rest[Math.min(files.indexOf(item), rest.length - 1)]
    // After the last file the caption stays, as a message.
    if (!next) return
    setActiveId(next.id)
    putText(next.caption)
  }
  const closeFiles = (): void => {
    const captions = withCaption().flatMap((f) => f.caption.trim() || [])
    release(files)
    setFiles([])
    putText(captions.join('\n'))
    input.current?.focus()
  }
  const setEdits = (item: PendingFile, edits: History): void =>
    setFiles((current) => current.map((f) => (f.id === item.id ? { ...f, edits } : f)))
  /** One choice for all photos that go out together. */
  const toggleHd = (): void =>
    setFiles((current) => current.map((f) => ({ ...f, hd: !active?.hd })))
  const toggleOnce = (item: PendingFile): void =>
    setFiles((current) => current.map((f) => (f.id === item.id ? { ...f, once: !f.once } : f)))
  const moveFile = (item: PendingFile, delta: -1 | 1): void =>
    setFiles((current) => {
      const i = current.findIndex((f) => f.id === item.id)
      const j = i + delta
      if (i < 0 || j < 0 || j >= current.length) return current
      const next = [...current]
      ;[next[i], next[j]] = [next[j] as PendingFile, next[i] as PendingFile]
      return next
    })

  const keptMentions = (from = text): Mention[] => mentionsIn(from, mentions)

  const clear = (): void => {
    setText('')
    setMentions([])
    setDraft(key, '')
    setReplyTo(null)
  }
  const sendFiles = async (): Promise<void> => {
    const queue = withCaption()
    const long = queue.find((f) => maxLength > 0 && [...f.caption].length > maxLength)
    if (long) return showFile(long)
    // Changed to another account meanwhile: never send it as an ordinary photo without a word.
    if (queue.some((f) => f.once && !takesOnce(chat, f.file))) {
      setFiles(queue.map((f) => ({ ...f, once: f.once && takesOnce(chat, f.file) })))
      showToast('View once is not possible in this chat', { tone: 'error' })
      return
    }
    const reply = replyTo
    const outs = queue.map((f, i) => ({
      reply_to: i === 0 ? reply?.id : undefined,
      mentions: keptMentions(f.caption),
    }))
    setFiles([])
    clear()
    try {
      // All of them first, so they go out in their order.
      const ready = await Promise.all(queue.map((f) => bake(f.file, f.edits.now, f.hd)))
      ready.forEach(({ file, size }, i) => {
        const item = queue[i] as PendingFile
        const caption = item.caption.trim()
        const options = { ...(size ?? item.size), view_once: item.once || undefined }
        if (item.once && caps.view_once_plain) {
          // Such a file goes alone on this network, so its caption follows as a message.
          void sendFile(chat.id, file, '', {}, options)
          if (caption) void sendText(chat.id, caption, outs[i])
        } else void sendFile(chat.id, file, caption, outs[i], options)
      })
      release(queue)
    } catch {
      setFiles((current) => [...queue, ...current])
      setActiveId(queue[0]?.id ?? null)
      putText(queue[0]?.caption ?? '')
      setReplyTo(reply)
      showToast('Could not change the photo. Undo the changes and try again.', { tone: 'error' })
    }
  }

  const submit = (): void => {
    if (!canSend) return
    typing.stop()
    if (editing) {
      const next = text.trim()
      if (next && next !== editing.text) void editMessage(editing, next)
      else setEditing(null)
      return
    }
    if (files.length > 0) return void sendFiles()
    void sendText(chat.id, text, { reply_to: replyTo?.id, mentions: keptMentions() })
    clear()
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (isComposing(event.nativeEvent)) return
    const mod = event.ctrlKey || event.metaKey
    if (showSuggest) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const step = event.key === 'ArrowDown' ? 1 : -1
        setPick((picked + step + suggestions.length) % suggestions.length)
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        suggestions[picked]?.apply()
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setDismissed(triggerId)
        return
      }
    }
    if (rest && !mod && !event.altKey && !event.shiftKey) {
      if (event.key === 'Tab') {
        event.preventDefault()
        completion.accept()
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        completion.dismiss()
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
      // Enter that is still held from picking this chat must not send its draft.
      if (!event.repeat) submit()
    } else if (
      event.key === 'ArrowUp' &&
      !(mod || event.altKey || event.shiftKey) &&
      text === '' &&
      !editing &&
      !active
    ) {
      // From the empty field up into the messages; the arrow keys go on from there.
      event.preventDefault()
      hotkeyActions.messages(useStore.getState())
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

  /** A pasted link goes in without what follows people; the toast puts it back as it was. */
  const pasteClean = (event: ReactClipboardEvent<HTMLTextAreaElement>): void => {
    if (!useStore.getState().prefs.cleanLinks) return
    const pasted = event.clipboardData.getData('text/plain')
    const clean = cleanLinks(pasted)
    if (clean === pasted) return
    event.preventDefault()
    const el = event.currentTarget
    insertText(el, clean)
    const end = el.selectionStart
    useStore.getState().showToast('Tracking taken out of the link', {
      tone: 'done',
      action: {
        label: 'Keep it',
        run: () => {
          // Only when it still stands where it was pasted.
          const from = end - clean.length
          if (input.current === el && el.value.slice(from, end) === clean)
            insertText(el, pasted, from, end)
        },
      },
    })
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
    const gif = file.type.startsWith('video/')
    void sendFile(chat.id, file, '', { reply_to: replyTo?.id }, { ...size, gif })
    setReplyTo(null)
  }

  // Voice messages
  const startRecording = async (begin = recorder.start): Promise<void> => {
    setNote('')
    setRecording(null)
    try {
      await begin()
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
  const toggleEmoji = useRef<() => void>(() => undefined)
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
    const onEmoji = (): void => toggleEmoji.current()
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
  /** On a phone the preview takes the whole screen, with the receiver and Send below the caption. */
  const staging = phone && !!active && !editing
  const canAdd = !editing && !active && !voiceMode
  /** On a phone what you can add, and GIFs and stickers, come in the place of the keyboard. */
  const thumbs = phone && touch
  const panel = useKeyboardPanel(canAdd && thumbs)
  const togglePanel = (kind: PanelKind): void => {
    // Within the tap, or iOS does not bring the keyboard.
    if (panel.open === kind) return input.current?.focus({ preventScroll: true })
    input.current?.blur()
    panel.show(kind)
  }
  useEffect(() => {
    toggleEmoji.current = () => {
      if (!thumbs) setPicker((open) => !open)
      else if (canAdd && caps.attachments) togglePanel('gif')
    }
  })
  /** Puts the link to a new meeting in the text; nothing is sent yet. */
  const addMeeting = async (): Promise<void> => {
    try {
      const { link } = await getClient().makeMeeting(chat.account_id, t('Meeting'))
      if (input.current) insertText(input.current, link)
    } catch (e) {
      showToast(bridgeError(e, 'Could not make a meeting'), { tone: 'error' })
    }
  }

  const addActions = (close: () => void): AddActions => {
    const then = (run: () => void) => () => {
      close()
      run()
    }
    const { openDialog } = useStore.getState()
    return {
      onMedia: then(() => mediaPicker.current?.click()),
      onCamera: then(() => cameraPicker.current?.click()),
      onFile: then(() => anyPicker.current?.click()),
      onPoll: then(() =>
        openDialog({ type: 'poll', chatId: chat.id, out: { reply_to: replyTo?.id } }),
      ),
      onLocation: then(() => openDialog({ type: 'location', chatId: chat.id })),
      onContact: then(() => openDialog({ type: 'send-contacts', chatId: chat.id })),
      onSchedule: then(schedule),
      onMeeting: then(() => void addMeeting()),
    }
  }
  const quoted = editing ?? replyTo
  const who = conversation.kind === 'dm' ? firstName(conversation.title) : conversation.title
  const placeholder =
    active && !editing
      ? 'Add a caption'
      : phone
        ? 'Message' // A name does not fit between the buttons, and is above the chat already.
        : merged || via !== network.name
          ? `Message ${who} via ${via}`
          : `Message ${who}`

  const sendButton = (
    <button
      type="submit"
      className="send"
      aria-label={editing ? 'Save' : 'Send'}
      disabled={!canSend}
      // The field keeps the focus, so the on-screen keyboard stays for the next message.
      onMouseDown={(e) => e.preventDefault()}
    >
      {editing ? <Check size={18} /> : <SendHorizontal size={staging ? 20 : 18} />}
      <Tick />
    </button>
  )
  const strip = active && !editing && (
    <Strip
      files={files}
      active={active}
      onPick={showFile}
      onRemove={removeFile}
      onMove={moveFile}
      onAdd={staging ? undefined : () => anyPicker.current?.click()}
    />
  )

  return (
    <div className="composer-wrap" ref={root}>
      {dragging && <div className="drop-hint">Drop to send via {via}</div>}
      {active &&
        stage &&
        !editing &&
        createPortal(
          <Stage
            key={active.id}
            item={active}
            onEdits={setEdits}
            onHd={toggleHd}
            onClose={closeFiles}
            onSend={submit}
          />,
          stage,
        )}
      <ScheduledStrip chatIds={conversation.chatIds} />
      {recorder.silent && <SilentNote onMic={() => void startRecording(recorder.restart)} />}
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
            index={picked}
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
            {quoted.kind !== 'view_once' && quoted.attachments[0] && (
              <QuotePicture key={quoted.id} attachment={quoted.attachments[0]} />
            )}
            <span className="truncate">
              <b>
                {editing
                  ? 'Editing'
                  : `Replying to ${replyTo?.sender.is_me ? 'yourself' : replyTo?.sender.name}`}
              </b>{' '}
              {tcore(displayName(gist(quoted)))}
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
            {FORMATS.filter((f) => f.key !== 'hidden' || caps.spoilers).map(
              ({ key: k, label, icon: Icon, combo }) => (
                <button
                  key={k}
                  type="button"
                  className="mini-btn"
                  aria-label={label}
                  title={combo ? `${label} (${showCombo(combo)})` : label}
                  // The text stays selected: the button never takes the focus.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    if (input.current) toggleMarker(input.current, MARKERS[k] ?? '')
                  }}
                >
                  <Icon size={15} />
                </button>
              ),
            )}
          </div>
        )}
        {!voiceMode && help.replies}
        {staging && files.length > 1 && strip}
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
            {canAdd &&
              (thumbs ? (
                <button
                  type="button"
                  className="tool-btn round add-btn panel-btn"
                  aria-label={panel.open === 'add' ? 'Show the keyboard' : 'Add'}
                  aria-expanded={panel.open === 'add'}
                  onClick={() => togglePanel('add')}
                >
                  {panel.open === 'add' ? <Keyboard size={22} /> : <Plus size={20} />}
                </button>
              ) : (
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
                    <PlusMenu chat={chat} canSchedule={text.trim() !== ''} {...addActions(close)} />
                  )}
                </Popover>
              ))}
            <div className="composer-field">
              {staging && (
                <button
                  type="button"
                  className="tool-btn"
                  aria-label="Add files"
                  title="Add files"
                  onClick={() => anyPicker.current?.click()}
                >
                  <ImagePlus size={20} />
                </button>
              )}
              <div className="composer-text">
                <textarea
                  ref={input}
                  rows={1}
                  value={text}
                  placeholder={rest && !text ? ' ' : placeholder}
                  aria-label="Message"
                  aria-autocomplete={showSuggest ? 'list' : undefined}
                  aria-controls={showSuggest ? 'composer-suggest' : undefined}
                  aria-activedescendant={showSuggest ? suggestId(picked) : undefined}
                  data-composer
                  onChange={(e) => change(e.target.value, e.target.selectionStart)}
                  spellCheck={spellcheck}
                  onSelect={(e) => {
                    const el = e.currentTarget
                    setCaret(el.selectionStart)
                    setMarked(el.selectionStart !== el.selectionEnd)
                  }}
                  onKeyDown={onKeyDown}
                  onFocus={() => {
                    setFocused(true)
                    panel.leave()
                  }}
                  onBlur={() => {
                    setFocused(false)
                    typing.stop()
                    setMarked(false)
                  }}
                  onPaste={(e) => {
                    if (e.clipboardData.files.length === 0) {
                      pasteClean(e)
                      return
                    }
                    e.preventDefault()
                    addFiles(e.clipboardData.files)
                  }}
                />
                {rest && (
                  <div ref={ghost} className="ghost" dir="auto">
                    <span className="typed" aria-hidden="true">
                      {text}
                    </span>
                    <span aria-hidden="true">{rest}</span>
                    <button
                      type="button"
                      tabIndex={-1}
                      title="Use the suggestion (Tab)"
                      aria-label="Use the suggestion"
                      // The field keeps the focus, and with it the suggestion.
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={completion.accept}
                    >
                      {touch ? 'Use' : 'Tab'}
                    </button>
                  </div>
                )}
              </div>
              <span className="sr-only" role="status">
                {rest && `Suggestion: ${rest}. Press Tab to use it.`}
              </span>
              {over > 0 && <span className="composer-over">{over} too long</span>}
              {help.button}
              {active && !editing && takesOnce(chat, active.file) && (
                <button
                  type="button"
                  className="tool-btn once-btn"
                  aria-label="View once"
                  title="View once"
                  aria-pressed={active.once}
                  onClick={() => toggleOnce(active)}
                >
                  <OnceMark />
                  <Tick />
                </button>
              )}
              {thumbs ? (
                canAdd &&
                caps.attachments && (
                  <button
                    type="button"
                    className="tool-btn emoji-btn panel-btn"
                    aria-label={panel.open === 'gif' ? 'Show the keyboard' : 'GIFs and stickers'}
                    aria-expanded={panel.open === 'gif'}
                    onClick={() => togglePanel('gif')}
                  >
                    {panel.open === 'gif' ? <Keyboard size={22} /> : <Sticker size={20} />}
                  </button>
                )
              ) : (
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
              )}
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
            {caps.attachments && !editing && !staging && (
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
                <Tick />
              </button>
            ) : (
              !staging && sendButton
            )}
          </div>
        )}
        {staging ? (
          <div className="stage-foot">
            <span className="stage-to truncate" title={conversation.title}>
              {conversation.title}
            </span>
            {sendButton}
          </div>
        ) : (
          strip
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
      {panel.shown === 'add' && (
        <AddPanel
          caps={caps}
          canSchedule={text.trim() !== ''}
          onClose={panel.close}
          {...addActions(panel.close)}
        />
      )}
      {panel.shown === 'gif' && (
        <GifPanel
          accountId={chat.account_id}
          video={!!caps.gif_video}
          onGif={(file, size) => {
            panel.close()
            sendGif(file, size)
          }}
          onSticker={(sticker) => {
            panel.close()
            void sendSticker(chat.id, sticker)
          }}
          onPackSticker={(sticker) => {
            panel.close()
            void sendPackSticker(sticker)
          }}
          onClose={panel.close}
        />
      )}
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

function PlusMenu(props: AddActions & { chat: Chat; canSchedule: boolean }) {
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
      {chat.capabilities.meeting && (
        <button type="button" className="menu-item" onClick={props.onMeeting}>
          <Video size={15} /> Link to a new meeting
        </button>
      )}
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
