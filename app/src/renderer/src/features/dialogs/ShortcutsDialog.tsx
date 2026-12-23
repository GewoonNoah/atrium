import { HOTKEYS, keysOf, showCombo, type HotkeyDef } from '@/lib/hotkeys'
import { favourites } from '@/lib/prefs'
import { useT3 } from '@/lib/t3'
import { useStore } from '@/store'
import { CHAT_NAMES, GESTURE_NAMES, gesturesHere } from '../settings-parts/Actions'
import { closeDialog, Modal } from './kit'

const GROUPS: HotkeyDef['group'][] = ['On a message', 'Write', 'Move around', 'Tidy up', 'App']

interface Line {
  label: string
  keys: string
}

/** Every key and gesture that works now, with your own choices in it. */
export function ShortcutsDialog() {
  const prefs = useStore((s) => s.prefs)
  const enter = prefs.enterSends === 'enter'
  const { message, chat } = gesturesHere(useT3())

  const fixed: Partial<Record<HotkeyDef['group'], Line[]>> = {
    'On a message': [
      {
        label: 'Give one of your reactions',
        keys: `1 – ${favourites(prefs.quickReactions).length}`,
      },
    ],
    Write: [
      { label: 'Send', keys: showCombo(enter ? 'enter' : 'mod+enter') },
      { label: 'New line', keys: showCombo(enter ? 'shift+enter' : 'enter') },
      { label: 'Edit your last message', keys: showCombo('arrowup') },
      { label: 'Bold', keys: showCombo('mod+b') },
      { label: 'Italic', keys: showCombo('mod+i') },
    ],
    'Move around': [
      { label: 'Open one of the first nine chats', keys: `${showCombo('mod+1')} – 9` },
      { label: 'Close or go back', keys: showCombo('escape') },
    ],
  }
  const mouse: Line[] = [
    { label: 'Double click beside a message', keys: GESTURE_NAMES[message(prefs.doubleClick)] },
    { label: 'Double click on the text', keys: GESTURE_NAMES[message(prefs.doubleClickText)] },
    { label: 'Middle click on a message', keys: GESTURE_NAMES[message(prefs.middleClick)] },
    { label: 'Swipe over a message', keys: prefs.swipeReply ? 'Reply' : 'Nothing' },
    { label: 'Double click on a chat', keys: CHAT_NAMES[chat(prefs.rowDoubleClick)] },
    { label: 'Middle click on a chat', keys: CHAT_NAMES[chat(prefs.rowMiddleClick)] },
    { label: 'Swipe a chat to the left', keys: CHAT_NAMES[chat(prefs.rowSwipeLeft)] },
    { label: 'Swipe a chat to the right', keys: CHAT_NAMES[chat(prefs.rowSwipeRight)] },
  ].filter((line) => line.keys !== GESTURE_NAMES.none)

  const change = (): void => {
    closeDialog()
    useStore.getState().openSettings('shortcuts')
  }

  return (
    <Modal
      label="Keyboard shortcuts"
      title="Keyboard shortcuts"
      sub="Point at a message, or walk to it with the arrow keys, for the keys on a message."
      width={760}
      onClose={closeDialog}
      onSubmit={closeDialog}
      foot={
        <>
          <span className="dlg-extra">
            <button type="button" className="btn" onClick={change}>
              Change shortcuts
            </button>
          </span>
          <button type="submit" className="btn primary" data-autofocus>
            Close
          </button>
        </>
      }
    >
      <div className="keysheet">
        {GROUPS.map((group) => (
          <Section
            key={group}
            title={group}
            lines={[
              ...HOTKEYS.filter((h) => h.group === group).map((h) => ({
                label: h.label,
                keys: showCombo(keysOf(h.id, prefs.hotkeys)),
              })),
              ...(fixed[group] ?? []),
            ].filter((line) => line.keys !== '')}
          />
        ))}
        {mouse.length > 0 && <Section title="Mouse and trackpad" lines={mouse} plain />}
      </div>
    </Modal>
  )
}

function Section({ title, lines, plain }: { title: string; lines: Line[]; plain?: boolean }) {
  return (
    <section>
      <h3>{title}</h3>
      <dl>
        {lines.map((line) => (
          <div key={line.label}>
            <dt>{line.label}</dt>
            <dd className={plain ? undefined : 'kbd'}>{line.keys}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
