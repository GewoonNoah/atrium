import { X } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Conversation } from '@/lib/merge'
import { useStore } from '@/store'
import type { SidePanel as SideState } from '@/store/types'
import { FilesPanel } from './FilesPanel'
import { FindPanel } from './FindPanel'
import { ThreadPanel } from './ThreadPanel'

interface ShellProps {
  title: string
  subtitle?: string
  actions?: ReactNode
  className?: string
  children: ReactNode
}

/** Frame of every side panel: a title, a close button and room for the content. */
export function PanelShell({ title, subtitle, actions, className = '', children }: ShellProps) {
  return (
    <aside className={`side-panel ${className}`} aria-label={title}>
      <header className="side-head">
        <div className="side-title">
          <h2 className="truncate">{title}</h2>
          {subtitle && <span className="truncate">{subtitle}</span>}
        </div>
        {actions}
        <button
          className="icon-btn small"
          aria-label={`Close ${title}`}
          title="Close (Esc)"
          onClick={() => useStore.getState().setSide(null)}
        >
          <X size={16} />
        </button>
      </header>
      {children}
    </aside>
  )
}

export function SidePanelHost({
  side,
  conversation,
}: {
  side: SideState
  conversation: Conversation
}) {
  switch (side.type) {
    case 'thread':
      return <ThreadPanel key={side.root.id} root={side.root} />
    case 'find':
      return <FindPanel key={conversation.key} conversation={conversation} />
    case 'files':
      return <FilesPanel key={conversation.key} conversation={conversation} />
  }
}
