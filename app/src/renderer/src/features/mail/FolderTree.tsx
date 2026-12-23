import {
  ChevronRight,
  ChevronsDownUp,
  Folder,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Pin,
  PinOff,
} from 'lucide-react'
import { useEffect, useMemo, useState, type DragEvent, type KeyboardEvent } from 'react'
import type { MailFolder } from '@/api/mail'
import {
  allFolders,
  findFolders,
  folderCount,
  foldersAbove,
  folderLabel,
  folderRows,
  folderTree,
  inboxHasFolders,
  unreadInside,
  type FolderNode,
} from '@/lib/mailFolders'
import { useStore } from '@/store'
import { useFolders } from '@/store/mailFolders'
import { ContextMenu } from '../RowMenu'
import { BoxMark } from './BoxMark'
import { countText, ROLE_ICONS } from './folderIcons'

/** From here on looking for a name is faster than going through the tree. */
const FIND_FROM = 15
/** How long mail has to hang above a closed folder before it opens. */
const SPRING_MS = 600

const isOpen =
  (open: Record<string, boolean>) =>
  (n: FolderNode): boolean =>
    n.children.length > 0 && (open[n.key] ?? n.folder?.role === 'inbox')

/** Lets mail be dropped on a folder of its own mailbox. */
function useMailDrop(folder: MailFolder | null, onRest?: () => void) {
  const fits = useFolders(
    (s) =>
      !!folder &&
      s.drag?.mailbox === folder.mailbox_id &&
      folder.role !== 'drafts' &&
      folder.role !== 'sent',
  )
  const dragging = useFolders((s) => !!s.drag)
  const [over, setOver] = useState(false)
  const rest = over && dragging && onRest
  useEffect(() => {
    if (!rest) return
    const timer = setTimeout(rest, SPRING_MS)
    return () => clearTimeout(timer)
    // Only when the pointer comes or goes; what opens is the same all that time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!rest])
  return {
    over: over && dragging && fits,
    /** Mail is in the air and this is no place for it. */
    off: dragging && !fits,
    handlers: {
      onDragOver: (e: DragEvent) => {
        if (!useFolders.getState().drag) return
        if (!over) setOver(true)
        if (!fits) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
      },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => {
        setOver(false)
        const { drag, setDrag } = useFolders.getState()
        if (!drag || !folder || !fits) return
        e.preventDefault()
        setDrag(null)
        void useStore.getState().moveMail(drag.ids, { folder })
      },
    },
  }
}

const openFolder = (f: MailFolder): void =>
  useStore.getState().openMail({
    mailbox: f.mailbox_id,
    // The inbox is what a mailbox shows by itself.
    folder: f.role === 'inbox' ? null : f.id,
  })

type OpenMenu = (folder: MailFolder, x: number, y: number) => void

const menuAt = (el: Element, open: (x: number, y: number) => void): void => {
  const at = el.getBoundingClientRect()
  open(at.left + 40, at.bottom)
}

/** The arrow keys go through the tree as in a file manager. */
function onTreeKey(e: KeyboardEvent<HTMLUListElement>): void {
  const row = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-folder]') : null
  if (!row) return
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-folder]')]
  const at = rows.indexOf(row)
  const depth = Number(row.dataset.depth)
  const { open } = row.dataset
  const toggle = (): void => useFolders.getState().setOpen({ [row.dataset.folder ?? '']: !open })
  switch (e.key) {
    case 'ArrowDown':
      rows[at + 1]?.focus()
      break
    case 'ArrowUp':
      rows[at - 1]?.focus()
      break
    case 'ArrowRight':
      if (open === 'true') rows[at + 1]?.focus()
      else if (open === 'false') useFolders.getState().setOpen({ [row.dataset.folder ?? '']: true })
      break
    case 'ArrowLeft':
      if (open === 'true') toggle()
      else rows.findLast((r, i) => i < at && Number(r.dataset.depth) < depth)?.focus()
      break
    default:
      return
  }
  e.preventDefault()
  e.stopPropagation()
}

function Row({
  node: n,
  depth,
  open,
  current,
  where,
  onMenu,
}: {
  node: FolderNode
  depth: number
  /** Undefined when there is nothing inside to show. */
  open?: boolean
  current: boolean
  /** The folders around it, where the tree does not show them. */
  where?: string
  onMenu: OpenMenu
}) {
  const f = n.folder
  const toggle = (): void => useFolders.getState().setOpen({ [n.key]: !open })
  const drop = useMailDrop(f, open === false ? toggle : undefined)
  const Icon = f?.role ? ROLE_ICONS[f.role] : open ? FolderOpen : Folder
  const own = f ? folderCount(f) : 0
  // A closed folder also speaks for the ones inside it.
  const inside = open === false ? unreadInside(n) : 0
  const count = own + inside
  return (
    <li
      className={`box-fold${drop.over ? ' drop-into' : ''}${drop.off ? ' drop-off' : ''}`}
      style={{ '--depth': depth } as React.CSSProperties}
      {...drop.handlers}
    >
      {open !== undefined && (
        <button
          className="box-fold-toggle"
          tabIndex={-1}
          aria-expanded={open}
          aria-label={`Folders in ${n.label}`}
          onClick={toggle}
        >
          <ChevronRight size={13} className={open ? 'open' : undefined} aria-hidden />
        </button>
      )}
      <button
        className="box-row folder"
        data-folder={n.key}
        data-depth={depth}
        data-open={open}
        aria-current={current || undefined}
        title={f?.name}
        onClick={() => (f ? openFolder(f) : toggle())}
        onContextMenu={(e) => {
          if (!f) return
          e.preventDefault()
          onMenu(f, e.clientX, e.clientY)
        }}
        onKeyDown={(e) => {
          if (!f || (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey))) return
          e.preventDefault()
          menuAt(e.currentTarget, (x, y) => onMenu(f, x, y))
        }}
      >
        <Icon size={15} aria-hidden="true" />
        <span className="truncate">
          <bdi>{n.label}</bdi>
          {where && <span className="box-where"> {where}</span>}
        </span>
        {count > 0 && (
          <span className={`mail-count${own === 0 ? ' inside' : ''}`}>{countText(count)}</span>
        )}
      </button>
      {f && (
        <button
          className="box-fold-more"
          tabIndex={-1}
          aria-label={`Actions for ${n.label}`}
          title="More"
          onClick={(e) => menuAt(e.currentTarget, (x, y) => onMenu(f, x, y))}
        >
          <MoreHorizontal size={14} aria-hidden="true" />
        </button>
      )}
    </li>
  )
}

function useFolderMenu() {
  const [menu, setMenu] = useState<{ folder: MailFolder; x: number; y: number } | null>(null)
  const pinned = useFolders((s) => !!menu && s.pins.some((p) => p.folder === menu.folder.id))
  const anyOpen = useFolders((s) => Object.values(s.open).some(Boolean))
  const { togglePin, setOpen } = useFolders.getState()
  const close = (): void => setMenu(null)
  const item = (Icon: typeof Pin, label: string, run: () => void) => (
    <button
      type="button"
      className="menu-item"
      onClick={() => {
        close()
        run()
      }}
    >
      <Icon size={15} aria-hidden="true" /> <span>{label}</span>
    </button>
  )
  const f = menu?.folder
  return {
    onMenu: ((folder, x, y) => setMenu({ folder, x, y })) as OpenMenu,
    menu: menu && f && (
      <ContextMenu
        x={menu.x}
        y={menu.y}
        label={`Actions for ${folderLabel(f)}`}
        onClose={() => setMenu(null)}
      >
        {item(pinned ? PinOff : Pin, pinned ? 'Unpin from the top' : 'Pin to the top', () =>
          togglePin({ mailbox: f.mailbox_id, folder: f.id }),
        )}
        {item(FolderPlus, 'New folder in here…', () =>
          useStore
            .getState()
            .openDialog({ type: 'mail-folder', mailbox: f.mailbox_id, parent: f.id }),
        )}
        {anyOpen &&
          item(ChevronsDownUp, 'Close all folders', () => {
            const { open } = useFolders.getState()
            const all = useStore.getState().mail.folders[f.mailbox_id] ?? []
            setOpen(
              Object.fromEntries(
                [...Object.keys(open), ...allFolders(folderTree(all)).map((n) => n.key)].map(
                  (key) => [key, false],
                ),
              ),
            )
          })}
      </ContextMenu>
    ),
  }
}

/** The folders of a mailbox, those inside others too. */
export function Folders({ mailbox, current }: { mailbox: string; current: string | null }) {
  const folders = useStore((s) => s.mail.folders[mailbox])
  const here = useStore((s) => !s.mail.page && s.mail.view.mailbox === mailbox)
  const open = useFolders((s) => s.open)
  const [find, setFind] = useState('')
  const { onMenu, menu } = useFolderMenu()
  const tree = useMemo(() => {
    const roots = folderTree(folders ?? [])
    // Without folders in it, the inbox is the row of the mailbox itself.
    return inboxHasFolders(folders) ? roots : roots.filter((n) => n.folder?.role !== 'inbox')
  }, [folders])

  // A folder that was opened from another place shows where it is.
  useEffect(() => {
    if (!current) return
    const node = allFolders(tree).find((n) => n.key === current)
    const state = isOpen(useFolders.getState().open)
    const closed = node ? foldersAbove(node).filter((n) => !state(n)) : []
    if (closed.length > 0)
      useFolders.getState().setOpen(Object.fromEntries(closed.map((n) => [n.key, true])))
    // Not when the tree changes: then a folder that somebody closed would open again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, !!folders])

  if (!folders) return null
  const words = find.trim()
  const rows = words ? findFolders(tree, words) : folderRows(tree, isOpen(open))
  return (
    <>
      <ul className="box-folders" onKeyDown={onTreeKey}>
        {(folders.length >= FIND_FROM || find) && (
          <li>
            <input
              className="input box-find"
              type="search"
              aria-label="Find a folder"
              placeholder="Find a folder"
              value={find}
              onChange={(e) => setFind(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && find) {
                  e.stopPropagation()
                  setFind('')
                } else if (e.key === 'Enter' && words && rows[0]?.folder) {
                  openFolder(rows[0].folder)
                  setFind('')
                }
              }}
            />
          </li>
        )}
        {rows.map((n) => (
          <Row
            key={n.key}
            node={n}
            depth={words ? 0 : Math.min(n.depth, 6)}
            open={words || n.children.length === 0 ? undefined : isOpen(open)(n)}
            current={
              here && (n.folder?.role === 'inbox' ? !current : !!current && n.key === current)
            }
            where={
              words
                ? foldersAbove(n)
                    .map((x) => x.label)
                    .join(' / ')
                : undefined
            }
            onMenu={onMenu}
          />
        ))}
        {words && rows.length === 0 && <li className="box-none">No folder with that name</li>}
      </ul>
      {menu}
    </>
  )
}

/** Folders of any mailbox that somebody wants close by. */
export function PinnedFolders() {
  const pins = useFolders((s) => s.pins)
  const folders = useStore((s) => s.mail.folders)
  const boxes = useStore((s) => s.mail.boxes)
  const place = useStore((s) => (s.mail.page ? null : s.mail.view.folder))
  const { onMenu, menu } = useFolderMenu()
  const known = JSON.stringify([...new Set(pins.map((p) => p.mailbox))])
  const loaded = boxes.length > 0
  useEffect(() => {
    if (!loaded) return
    const { mail, loadMailFolders } = useStore.getState()
    for (const id of JSON.parse(known) as string[])
      if (!mail.folders[id] && mail.boxes.some((b) => b.id === id)) void loadMailFolders(id)
  }, [known, loaded])
  const shown = pins.flatMap((p) => {
    const folder = folders[p.mailbox]?.find((f) => f.id === p.folder)
    const box = boxes.find((b) => b.id === p.mailbox)
    return folder && box ? [{ folder, box }] : []
  })
  if (shown.length === 0) return null
  return (
    <div className="box-pins">
      <span className="section-label">Pinned</span>
      <ul className="box-folders">
        {shown.map(({ folder, box }) => (
          <PinnedRow
            key={folder.id}
            folder={folder}
            mark={boxes.length > 1 ? <BoxMark box={box} size={18} /> : null}
            box={box.name}
            current={place === folder.id}
            onMenu={onMenu}
          />
        ))}
      </ul>
      {menu}
    </div>
  )
}

function PinnedRow({
  folder: f,
  mark,
  box,
  current,
  onMenu,
}: {
  folder: MailFolder
  mark: React.ReactNode
  box: string
  current: boolean
  onMenu: OpenMenu
}) {
  const drop = useMailDrop(f)
  const Icon = f.role ? ROLE_ICONS[f.role] : Folder
  const count = folderCount(f)
  return (
    <li
      className={`box-fold${drop.over ? ' drop-into' : ''}${drop.off ? ' drop-off' : ''}`}
      {...drop.handlers}
    >
      <button
        className="box-row folder pinned"
        aria-current={current || undefined}
        title={`${f.name} · ${box}`}
        onClick={() => openFolder(f)}
        onContextMenu={(e) => {
          e.preventDefault()
          onMenu(f, e.clientX, e.clientY)
        }}
      >
        {mark ?? <Icon size={15} aria-hidden="true" />}
        <span className="truncate">
          <bdi>{folderLabel(f)}</bdi>
        </span>
        {count > 0 && <span className="mail-count">{countText(count)}</span>}
      </button>
      <button
        className="box-fold-more"
        aria-label={`Actions for ${folderLabel(f)}`}
        title="More"
        onClick={(e) => menuAt(e.currentTarget, (x, y) => onMenu(f, x, y))}
      >
        <MoreHorizontal size={14} aria-hidden="true" />
      </button>
    </li>
  )
}
