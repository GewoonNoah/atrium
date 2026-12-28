import { ArrowDown, ArrowUp, Plus, RotateCcw, X } from 'lucide-react'
import { PHONE_PAGES, usePhoneTabs, useRailPages } from '@/hooks/usePhoneTabs'
import { MAX_PHONE_TABS, moved, PHONE_TABS, type PhoneTab } from '@/lib/phoneTabs'
import { RAIL_PAGES } from '@/lib/railPages'
import { useStore } from '@/store'

/** Which pages the bar at the bottom of a phone has, and in which order. */
export function PhoneBarEditor() {
  const { tabs } = usePhoneTabs()
  const own = useStore((s) => s.prefs.phoneTabs.length > 0)
  return (
    <BarEditor
      tabs={tabs}
      all={PHONE_TABS}
      max={MAX_PHONE_TABS}
      own={own}
      save={(next) => useStore.getState().setPref('phoneTabs', next)}
    />
  )
}

/** Which pages the side bar has, and in which order. */
export function SideBarEditor() {
  const { pages } = useRailPages()
  const own = useStore((s) => s.prefs.railPages.length > 0)
  return (
    <BarEditor
      tabs={pages}
      all={RAIL_PAGES}
      max={RAIL_PAGES.length}
      own={own}
      save={(next) => useStore.getState().setPref('railPages', next)}
    />
  )
}

interface BarEditorProps<T extends PhoneTab> {
  /** What is in the bar now. */
  tabs: readonly T[]
  all: readonly T[]
  max: number
  /** Somebody chose, so there is something to undo. */
  own: boolean
  /** An empty list lets Atrium choose. */
  save: (next: T[]) => void
}

function BarEditor<T extends PhoneTab>({ tabs, all, max, own, save }: BarEditorProps<T>) {
  const full = tabs.length >= max
  const rest = all.filter((id) => !tabs.includes(id))

  return (
    <div className="bar-editor">
      <ol aria-label="In the bar">
        {tabs.map((id, i) => {
          const { icon: Icon, label } = PHONE_PAGES[id]
          return (
            <li key={id}>
              <Icon size={18} aria-hidden="true" />
              <span className="truncate">{label}</span>
              <button
                type="button"
                className="icon-btn small"
                aria-label={`Move ${label} forward`}
                disabled={i === 0}
                onClick={() => save(moved(tabs, id, -1))}
              >
                <ArrowUp size={16} />
              </button>
              <button
                type="button"
                className="icon-btn small"
                aria-label={`Move ${label} back`}
                disabled={i === tabs.length - 1}
                onClick={() => save(moved(tabs, id, 1))}
              >
                <ArrowDown size={16} />
              </button>
              <button
                type="button"
                className="icon-btn small"
                aria-label={`Take ${label} out of the bar`}
                disabled={id === 'chats'}
                onClick={() => save(tabs.filter((t) => t !== id))}
              >
                <X size={16} />
              </button>
            </li>
          )
        })}
      </ol>
      {rest.length > 0 && (
        <div className="toggle-chips" role="group" aria-label="Add to the bar">
          {rest.map((id) => (
            <button key={id} type="button" disabled={full} onClick={() => save([...tabs, id])}>
              <Plus size={14} aria-hidden="true" /> {PHONE_PAGES[id].label}
            </button>
          ))}
        </div>
      )}
      {own && (
        <button type="button" className="btn" onClick={() => save([])}>
          <RotateCcw size={14} aria-hidden="true" /> Let Atrium choose
        </button>
      )}
    </div>
  )
}
