import { CalendarCheck, ChevronRight, Mails, PenLine } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ALL_INBOXES, inAtrium } from '@/lib/mail'
import { boxBlocks } from '@/lib/mailGroups'
import { useStore } from '@/store'
import { ALL_TOGETHER, useFolders } from '@/store/mailFolders'
import { Folders, PinnedFolders } from './FolderTree'
import {
  BoxGroup,
  BoxRow,
  Count,
  ListMenu,
  PlaceRow,
  Places,
  ReadyRow,
  Together,
  Unfinished,
  type BoxMenuFor,
} from './Mailboxes'

/** Where the overview was scrolled to, for who comes back from a folder. */
let scrolled = 0

/**
 * What the side bar of mail is on a phone: a page with every mailbox, and below that the folders of
 * all of them together and of each one, in sections that fold.
 */
export function BoxOverview() {
  const boxes = useStore((s) => s.mail.boxes)
  const total = boxes.reduce((n, b) => n + b.unread, 0)
  const page = useRef<HTMLElement>(null)
  const [menu, setMenu] = useState<(BoxMenuFor & { x: number; y: number }) | null>(null)
  useLayoutEffect(() => {
    const el = page.current
    if (!el) return
    el.scrollTop = scrolled
    return () => {
      scrolled = el.scrollTop
    }
  }, [])

  return (
    <nav className="mail-page mail-overview scroll" aria-label="Mailboxes" ref={page}>
      <div className="mail-page-in">
        <header className="mail-page-head">
          <h1>Mailboxes</h1>
          <button
            className="icon-btn"
            aria-label="New mail"
            onClick={() => useStore.getState().startMail({})}
          >
            <PenLine size={20} aria-hidden="true" />
          </button>
        </header>
        <div className="mail-card">
          <button className="box-row" onClick={() => useStore.getState().openMail(ALL_INBOXES)}>
            <span className="box-icon">
              <Mails size={18} aria-hidden="true" />
            </span>
            <span className="truncate">All inboxes</span>
            <Count n={total} />
          </button>
          {boxBlocks(boxes).map((block) => {
            const rows = (shown: typeof boxes): ReactNode =>
              shown.map((box) => (
                <BoxRow key={box.id} box={box} onMenu={(x, y) => setMenu({ box, x, y })} />
              ))
            if (!block.group) return rows(block.boxes)
            return (
              <BoxGroup
                key={`group:${block.group}`}
                group={block.group}
                boxes={block.boxes}
                onMenu={(x, y) => setMenu({ group: block.group, x, y })}
              >
                {rows}
              </BoxGroup>
            )
          })}
        </div>
        <PinnedFolders />
        <Unfinished />
        <Fold id={ALL_TOGETHER} title="All mailboxes">
          <Together />
        </Fold>
        {boxes
          .filter((b) => inAtrium(b))
          .map((box) => (
            <Fold key={box.id} id={box.id} title={<bdi>{box.name}</bdi>}>
              <BoxFolders mailbox={box.id} />
            </Fold>
          ))}
        <section>
          <h2 className="mail-fold">More</h2>
          <div className="mail-card">
            <PlaceRow page="today" icon={CalendarCheck} label="Today" />
            <ReadyRow />
            <Places full={boxes.some((b) => b.kind === 'imap')} all />
          </div>
        </section>
      </div>
      {menu && <ListMenu menu={menu} onClose={() => setMenu(null)} />}
    </nav>
  )
}

function Fold({ id, title, children }: { id: string; title: ReactNode; children: ReactNode }) {
  const open = useFolders((s) => !s.folded.includes(id))
  const body = useId()
  return (
    <section>
      <h2>
        <button
          className="mail-fold"
          aria-expanded={open}
          aria-controls={body}
          onClick={() => useFolders.getState().toggleFold(id)}
        >
          <span className="truncate">{title}</span>
          <ChevronRight size={18} className={open ? 'open' : undefined} aria-hidden="true" />
        </button>
      </h2>
      <div className="mail-card" id={body} hidden={!open}>
        {open && children}
      </div>
    </section>
  )
}

function BoxFolders({ mailbox }: { mailbox: string }) {
  useEffect(() => {
    const { mail, loadMailFolders } = useStore.getState()
    if (!mail.folders[mailbox]) void loadMailFolders(mailbox)
  }, [mailbox])
  return <Folders mailbox={mailbox} current={null} whole />
}
