import { Tick } from '@/components/Tick'
import { MoreHorizontal, Plus, Star, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { EmojiGrid } from '@/components/EmojiGrid'
import { hapticsBy } from '@/lib/haptics'
import { defaultPrefs, favourites, type Prefs } from '@/lib/prefs'
import {
  CHAT_ACTIONS,
  CHAT_GESTURES,
  cleanReactions,
  HOVER_EMOJI,
  known,
  MAX_REACTIONS,
  MAX_ROW_ACTIONS,
  MESSAGE_ACTIONS,
  MESSAGE_GESTURES,
  toggled,
  type ChatGesture,
  type MessageGesture,
} from '@/lib/quick'
import { useT3 } from '@/lib/t3'
import { useStore } from '@/store'
import { hasOwnWindow } from '../chatActions'
import { MESSAGE_META } from '../messageActions'
import { Floating } from '../thread-parts/Floating'
import { Group, Row, Segmented, Switch } from './kit'

export const GESTURE_NAMES: Record<MessageGesture, string> = {
  none: 'Nothing',
  reply: 'Reply',
  like: 'Give your first reaction',
  react: 'Pick a reaction',
  copy: 'Copy text',
  forward: 'Forward',
  bookmark: 'Bookmark',
  t3: 'Send to T3 Code',
}

export const CHAT_NAMES: Record<ChatGesture, string> = {
  none: 'Nothing',
  read: 'Mark as read or unread',
  archive: 'Archive',
  pin: 'Pin or unpin',
  mute: 'Mute or unmute',
  later: 'Remind me later',
  window: 'Open in own window',
}

/** What a gesture comes down to on this computer: without T3 Code its choice does nothing. */
export const gesturesHere = (
  t3: boolean,
): { message: (g: MessageGesture) => MessageGesture; chat: (g: ChatGesture) => ChatGesture } => ({
  message: (g) => (g in GESTURE_NAMES && (g !== 't3' || t3) ? g : 'none'),
  chat: (g) => (g in CHAT_NAMES && (g !== 'window' || hasOwnWindow()) ? g : 'none'),
})

const KEYS = [
  'quickReactions',
  'hoverEmoji',
  'hoverButtons',
  'doubleClick',
  'doubleClickText',
  'middleClick',
  'reactionClick',
  'swipeReply',
  'rowActions',
  'rowMiddleClick',
  'rowDoubleClick',
  'rowSwipeLeft',
  'rowSwipeRight',
  'haptics',
  'playNextVoice',
  'readOnArchive',
] as const satisfies readonly (keyof Prefs)[]

const setPref: ReturnType<typeof useStore.getState>['setPref'] = (key, value) =>
  useStore.getState().setPref(key, value)

/** What one click, one gesture or a hover does to a message and to a chat. */
export function ActionSettings() {
  const prefs = useStore((s) => s.prefs)
  const t3 = useT3()
  const changed = KEYS.some((k) => JSON.stringify(prefs[k]) !== JSON.stringify(defaultPrefs[k]))
  const buttons = known(prefs.hoverButtons, MESSAGE_ACTIONS)
  const tools = known(prefs.rowActions, CHAT_ACTIONS)
  // What this computer cannot do is not offered here; a choice from another computer stays.
  const { message, chat } = gesturesHere(t3)
  const gestures = MESSAGE_GESTURES.filter((g) => g !== 't3' || t3)
  const chatGestures = CHAT_GESTURES.filter((g) => g !== 'window' || hasOwnWindow())

  return (
    <>
      <Group title="Reactions">
        <Row
          id="quick-reactions"
          title="Your reactions"
          hint="One click away on every message, and on the keys 1 to 8. The first is your favourite."
          stacked
        >
          <ReactionEditor stored={prefs.quickReactions} />
        </Row>
        <Row id="reaction-click" title="Click on a reaction">
          <Segmented
            label="Click on a reaction"
            value={prefs.reactionClick}
            options={[
              { value: 'who', label: 'Show who' },
              { value: 'toggle', label: 'React too' },
            ]}
            onChange={(v) => setPref('reactionClick', v)}
          />
        </Row>
      </Group>

      <Group title="By itself">
        <Switch
          id="play-next-voice"
          title="Play voice messages one after another"
          hint="When one ends, the voice message right after it starts."
          checked={prefs.playNextVoice}
          onChange={(v) => setPref('playNextVoice', v)}
        />
        <Switch
          id="read-on-archive"
          title="Mark as read when you archive"
          checked={prefs.readOnArchive}
          onChange={(v) => setPref('readOnArchive', v)}
        />
        {hapticsBy() && (
          <Switch
            id="haptics"
            title="Haptic feedback"
            hint={
              hapticsBy() === 'switch'
                ? 'A small tick when you tap a button such as Send. Newer versions of iOS do not allow it for swipes.'
                : 'A small tick when you swipe, hold a chat or message, or tap a button such as Send.'
            }
            checked={prefs.haptics}
            onChange={(v) => setPref('haptics', v)}
          />
        )}
      </Group>

      <Group title="When you point at a message" summary="Reactions and buttons" fold>
        <Preview prefs={prefs} t3={t3} />
        <Row id="hover-emoji" title="Reactions to show">
          <Segmented
            label="Reactions to show"
            value={prefs.hoverEmoji}
            options={HOVER_EMOJI.map((n) => ({ value: n as number, label: n ? `${n}` : 'None' }))}
            onChange={(v) => setPref('hoverEmoji', v)}
          />
        </Row>
        <Row id="hover-buttons" title="Buttons to show" stacked>
          <div className="toggle-chips" role="group" aria-label="Buttons to show">
            {MESSAGE_ACTIONS.filter((a) => a !== 't3' || t3).map((a) => {
              const { label, icon: Icon } = MESSAGE_META[a]
              return (
                <button
                  key={a}
                  type="button"
                  aria-pressed={buttons.includes(a)}
                  onClick={() => setPref('hoverButtons', toggled(buttons, a, MESSAGE_ACTIONS))}
                >
                  <Icon size={14} aria-hidden="true" /> {label}
                  <Tick />
                </button>
              )
            })}
          </div>
        </Row>
      </Group>

      <Group
        title="Mouse and trackpad on a message"
        summary="Double click, middle button and swipe"
        fold
      >
        <Choice
          id="double-click"
          title="Double click beside a message"
          value={message(prefs.doubleClick)}
          options={gestures}
          names={GESTURE_NAMES}
          onChange={(v) => setPref('doubleClick', v)}
        />
        <Choice
          id="double-click-text"
          title="Double click on the text"
          hint="With Nothing it selects a word, as in any app."
          value={message(prefs.doubleClickText)}
          options={gestures}
          names={GESTURE_NAMES}
          onChange={(v) => setPref('doubleClickText', v)}
        />
        <Choice
          id="middle-click"
          title="Middle mouse button"
          value={message(prefs.middleClick)}
          options={gestures}
          names={GESTURE_NAMES}
          onChange={(v) => setPref('middleClick', v)}
        />
        <Switch
          id="swipe-reply"
          title="Swipe to answer"
          hint="Two fingers sideways over a message on a trackpad, or one finger to the right on a touch screen."
          checked={prefs.swipeReply}
          onChange={(v) => setPref('swipeReply', v)}
        />
      </Group>

      <Group title="On a chat in the inbox" summary="Buttons, clicks and swipes" fold>
        <Row
          id="row-actions"
          title="Buttons to show"
          hint={`When you point at a chat. At most ${MAX_ROW_ACTIONS}.`}
          stacked
        >
          <div className="toggle-chips" role="group" aria-label="Buttons on a chat">
            {CHAT_ACTIONS.filter((a) => a !== 'window' || hasOwnWindow()).map((a) => {
              const on = tools.includes(a)
              return (
                <button
                  key={a}
                  type="button"
                  aria-pressed={on}
                  disabled={!on && tools.length >= MAX_ROW_ACTIONS}
                  onClick={() => setPref('rowActions', toggled(tools, a, CHAT_ACTIONS))}
                >
                  {CHAT_NAMES[a]}
                  <Tick />
                </button>
              )
            })}
          </div>
        </Row>
        <Choice
          id="row-double-click"
          title="Double click"
          value={chat(prefs.rowDoubleClick)}
          options={chatGestures}
          names={CHAT_NAMES}
          onChange={(v) => setPref('rowDoubleClick', v)}
        />
        <Choice
          id="row-middle-click"
          title="Middle mouse button"
          value={chat(prefs.rowMiddleClick)}
          options={chatGestures}
          names={CHAT_NAMES}
          onChange={(v) => setPref('rowMiddleClick', v)}
        />
        <Choice
          id="row-swipe-left"
          title="Swipe left"
          brief
          hint="Two fingers on a trackpad, one on a touch screen. A short swipe with a finger shows buttons, a long one does this right away. With nothing chosen for left and right, a finger archives to the left and marks as read to the right."
          value={chat(prefs.rowSwipeLeft)}
          options={chatGestures}
          names={CHAT_NAMES}
          onChange={(v) => setPref('rowSwipeLeft', v)}
        />
        <Choice
          id="row-swipe-right"
          title="Swipe right"
          value={chat(prefs.rowSwipeRight)}
          options={chatGestures}
          names={CHAT_NAMES}
          onChange={(v) => setPref('rowSwipeRight', v)}
        />
      </Group>

      {changed && (
        <button
          type="button"
          className="btn"
          onClick={() => KEYS.forEach((k) => setPref(k, defaultPrefs[k]))}
        >
          Reset quick actions
        </button>
      )}
    </>
  )
}

function Choice<T extends string>(props: {
  id: string
  title: string
  hint?: string
  brief?: boolean
  value: T
  options: readonly T[]
  names: Record<T, string>
  onChange: (value: T) => void
}) {
  const { id, title, hint, brief, value, options, names, onChange } = props

  return (
    <Row id={id} title={title} hint={hint} brief={brief}>
      <select
        className="input select"
        aria-label={title}
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
      >
        {options.map((o) => (
          <option key={o} value={o}>
            {names[o]}
          </option>
        ))}
      </select>
    </Row>
  )
}

/** A message with the buttons as they will show, built from the real classes. */
function Preview({ prefs, t3 }: { prefs: Prefs; t3: boolean }) {
  const emoji = favourites(prefs.quickReactions).slice(0, prefs.hoverEmoji)
  const buttons = known(prefs.hoverButtons, MESSAGE_ACTIONS).filter(
    (a) => (a !== 't3' || t3) && a !== 'edit' && a !== 'delete',
  )
  return (
    <div className="srow act-preview" aria-hidden="true">
      <div className="msg-actions">
        {emoji.map((e) => (
          <span className="mini-btn emoji" key={e}>
            {e}
          </span>
        ))}
        {buttons.map((a) => {
          const { icon: Icon } = MESSAGE_META[a]
          return (
            <span className="mini-btn" key={a}>
              <Icon size={15} />
            </span>
          )
        })}
        <span className="mini-btn">
          <MoreHorizontal size={15} />
        </span>
      </div>
      <div className="msg them">
        <div className="bubble">Shall we meet at eight?</div>
      </div>
    </div>
  )
}

/** The row of emoji: click one to change it, make it the first or take it out. */
function ReactionEditor({ stored }: { stored: string[] }) {
  const list = favourites(stored)
  const [open, setOpen] = useState<{ el: HTMLElement; at: number } | null>(null)
  const save = (next: string[]): void => {
    setPref('quickReactions', cleanReactions(next))
    setOpen(null)
  }
  const current = open ? list[open.at] : undefined
  return (
    <div className="react-editor" role="group" aria-label="Your reactions">
      {list.map((e, i) => (
        <button
          key={e}
          type="button"
          aria-label={i === 0 ? `Change ${e}, your favourite` : `Change ${e}`}
          aria-haspopup="dialog"
          onClick={(event) => setOpen({ el: event.currentTarget, at: i })}
        >
          {e}
        </button>
      ))}
      {list.length < MAX_REACTIONS && (
        <button
          type="button"
          className="add"
          aria-label="Add a reaction"
          title="Add a reaction"
          aria-haspopup="dialog"
          onClick={(event) => setOpen({ el: event.currentTarget, at: list.length })}
        >
          <Plus size={16} aria-hidden="true" />
        </button>
      )}
      {open && (
        <Floating
          anchor={{ el: open.el }}
          label="Pick an emoji"
          className="float-picker"
          onClose={() => setOpen(null)}
        >
          {current && (
            <div className="react-editor-bar">
              <button
                type="button"
                className="btn"
                disabled={open.at === 0}
                onClick={() => save([current, ...list.filter((e) => e !== current)])}
              >
                <Star size={14} aria-hidden="true" /> Favourite
              </button>
              <button
                type="button"
                className="btn"
                disabled={list.length === 1}
                onClick={() => save(list.filter((e) => e !== current))}
              >
                <Trash2 size={14} aria-hidden="true" /> Remove
              </button>
            </div>
          )}
          <EmojiGrid
            onPick={(emoji) =>
              // An emoji that is already in the row moves here instead of showing twice.
              save([
                ...list.slice(0, open.at).filter((e) => e !== emoji),
                emoji,
                ...list.slice(open.at + 1).filter((e) => e !== emoji),
              ])
            }
          />
        </Floating>
      )}
    </div>
  )
}
