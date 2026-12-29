import { Search } from 'lucide-react'
import { useState } from 'react'
import { allKeysOf, HOTKEYS, showCombo, type HotkeyDef } from '@/lib/hotkeys'
import { favourites } from '@/lib/prefs'
import { useT3 } from '@/lib/t3'
import { useStore } from '@/store'
import { CHAT_NAMES, GESTURE_NAMES, gesturesHere } from '../settings-parts/Actions'
import { showMailKey } from '@/lib/mailKeys'
import { MAIL_COMMANDS, MAIL_PAGES, matches } from '../commands'
import { closeDialog, Empty, Modal } from './kit'

const GROUPS: HotkeyDef['group'][] = ['On a message', 'Write', 'Move around', 'Tidy up', 'App']

interface Line {
  label: string
  keys: string
}

/** Every key and gesture that works now, with your own choices in it. */
export function ShortcutsDialog() {
  const prefs = useStore((s) => s.prefs)
  const [query, setQuery] = useState('')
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
      { label: 'Pick a message, from an empty field', keys: showCombo('arrowup') },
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

  const wanted = (title: string, lines: Line[]): Line[] => {
    const q = query.trim()
    if (!q || matches(q, title)) return lines
    return lines.filter((l) => matches(q, l.label) || matches(q, l.keys))
  }
  const groups = GROUPS.map((title) => ({
    title,
    lines: wanted(title, [
      ...HOTKEYS.filter((h) => h.group === title).map((h) => ({
        label: h.label,
        keys: allKeysOf(h.id, prefs.hotkeys).map(showCombo).join(' / '),
      })),
      ...(fixed[title] ?? []),
    ]).filter((line) => line.keys !== ''),
  })).filter((group) => group.lines.length > 0)
  const mail: Line[] = [
    { label: 'New mail', keys: showMailKey('compose', prefs.hotkeys) },
    { label: 'Search mail', keys: showMailKey('search', prefs.hotkeys) },
    { label: 'Open', keys: showMailKey('open', prefs.hotkeys) },
    ...MAIL_COMMANDS.map(([key, label]) => ({ label, keys: showMailKey(key, prefs.hotkeys) })),
    { label: 'Mail: Inbox', keys: showMailKey('inbox', prefs.hotkeys) },
    ...MAIL_PAGES.flatMap(([, label, , key]) =>
      key ? [{ label, keys: showMailKey(key, prefs.hotkeys) }] : [],
    ),
  ]
  const calendar: Line[] = [
    { label: 'New event', keys: 'N' },
    { label: 'Open the next event', keys: 'O' },
    { label: 'Today', keys: 'T' },
    { label: 'Earlier', keys: `${showCombo('arrowleft')} / K` },
    { label: 'Later', keys: `${showCombo('arrowright')} / J` },
    { label: 'Day', keys: 'D' },
    { label: '2 days', keys: '2' },
    { label: 'Week', keys: 'W' },
    { label: 'Month', keys: 'M' },
    { label: 'List', keys: 'L' },
    { label: 'Search the calendar', keys: '/' },
    { label: 'Find free time', keys: 'F' },
    { label: 'Show or hide the calendars', keys: 'B' },
    { label: 'Select events to move together', keys: `${showCombo('shift')} + click` },
    { label: 'Edit the open event', keys: 'E' },
    { label: 'Join the open event', keys: 'J' },
    { label: 'Delete the open event', keys: showCombo('delete') },
  ]
  const photo: Line[] = [
    { label: 'Previous', keys: showCombo('arrowleft') },
    { label: 'Next', keys: showCombo('arrowright') },
    { label: 'Copy image', keys: showCombo('mod+c') },
    { label: 'Save', keys: showCombo('mod+s') },
    { label: 'Zoom in', keys: '+' },
    { label: 'Zoom out', keys: '-' },
    { label: 'Whole photo', keys: '0' },
    { label: 'Full size', keys: '1' },
    { label: 'Rotate', keys: 'R' },
    { label: 'Details', keys: 'I' },
  ]
  const pages = [
    { title: 'In mail', lines: wanted('In mail', mail) },
    { title: 'In the calendar', lines: wanted('In the calendar', calendar) },
    { title: 'In a photo', lines: wanted('In a photo', photo) },
  ].filter((group) => group.lines.length > 0)
  const withMouse = wanted('Mouse and trackpad', mouse)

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
          <button type="submit" className="btn primary">
            Close
          </button>
        </>
      }
    >
      <div className="inbox-search mail-search keysheet-search">
        <Search size={15} aria-hidden="true" />
        <input
          data-autofocus
          type="text"
          value={query}
          placeholder="Search shortcuts"
          aria-label="Search shortcuts"
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // Enter closes the dialog, but not halfway a search.
            if (e.key === 'Enter' && query) e.preventDefault()
          }}
        />
      </div>
      <div className="keysheet">
        {groups.map((group) => (
          <Section key={group.title} title={group.title} lines={group.lines} />
        ))}
        {pages.map((group) => (
          <Section key={group.title} title={group.title} lines={group.lines} />
        ))}
        {withMouse.length > 0 && <Section title="Mouse and trackpad" lines={withMouse} plain />}
      </div>
      {groups.length + pages.length + withMouse.length === 0 && <Empty>No shortcut matches.</Empty>}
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
