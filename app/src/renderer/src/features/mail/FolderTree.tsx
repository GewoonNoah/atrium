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
import type { Mailbox, MailFolder } from '@/api/mail'
import { Popover } from '@/components/Popover'
import { td } from '@/lib/i18n'
import {
  allFolders,
  findFolders,
  folderCount,
  foldersAbove,
  folderLabel,
  folderRows,
  folderStateKey,
  folderTree,
  inboxHasFolders,
  unreadInside,
  type FolderNode,
} from '@/lib/mailFolders'
import { isComposing } from '@/lib/keys'
import { useStore } from '@/store'
import { samePin, useFolders } from '@/store/mailFolders'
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
    n.children.length > 0 && (open[folderStateKey(n)] ?? open[n.key] ?? n.folder?.role === 'inbox')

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

/** Outlook's inbox count comes from the page. The folder index can be incomplete. */
function useFolderCount(folder: MailFolder | null): number {
  return useStore((s) => {
    if (!folder) return 0
    if (folder.role === 'inbox') {
      const box = s.mail.boxes.find((b) => b.id === folder.mailbox_id)
      if (box?.kind === 'web') return box.unread
    }
    return folderCount(folder)
  })
}

/** A direct button keeps the folder picker open without a second sheet on top. */
function PinButton({ folder }: { folder: MailFolder }) {
  const pin = { mailbox: folder.mailbox_id, folder: folder.id }
  const pinned = useFolders((s) => s.pins.some((p) => samePin(p, pin)))
  const Icon = pinned ? PinOff : Pin
  const label = pinned ? 'Unpin from the top' : 'Pin to the top'
  return (
    <button
      className="box-fold-more"
      aria-label={label}
      aria-description={folder.name}
      title={label}
      onClick={() => useFolders.getState().togglePin(pin)}
    >
      <Icon size={15} aria-hidden="true" />
    </button>
  )
}

function Row({
  node: n,
  depth,
  open,
  current,
  where,
  onMenu,
  onChoose,
}: {
  node: FolderNode
  depth: number
  /** Undefined when there is nothing inside to show. */
  open?: boolean
  current: boolean
  /** The folders around it, where the tree does not show them. */
  where?: string
  onMenu: OpenMenu
  onChoose?: () => void
}) {
  const f = n.folder
  const toggle = (): void => useFolders.getState().setOpen({ [folderStateKey(n)]: !open })
  const drop = useMailDrop(f, open === false ? toggle : undefined)
  const Icon = f?.role ? ROLE_ICONS[f.role] : open ? FolderOpen : Folder
  const own = useFolderCount(f)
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
        data-folder={folderStateKey(n)}
        data-depth={depth}
        data-open={open}
        aria-current={current || undefined}
        title={f?.name}
        onClick={() => {
          if (!f) return toggle()
          openFolder(f)
          onChoose?.()
        }}
        onContextMenu={(e) => {
          if (!f || onChoose) return
          e.preventDefault()
          onMenu(f, e.clientX, e.clientY)
        }}
        onKeyDown={(e) => {
          if (!f || onChoose || (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)))
            return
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
      {f && onChoose && <PinButton folder={f} />}
      {f && !onChoose && (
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
  const pinned = useFolders(
    (s) =>
      !!menu &&
      s.pins.some((p) => samePin(p, { mailbox: menu.folder.mailbox_id, folder: menu.folder.id })),
  )
  const folders = useStore((s) => menu && s.mail.folders[menu.folder.mailbox_id])
  const expanded = useFolders((s) => s.open)
  const openNodes = folders ? allFolders(folderTree(folders)).filter(isOpen(expanded)) : []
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
  const web = useStore((s) => s.mail.boxes.find((b) => b.id === f?.mailbox_id)?.kind === 'web')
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
        {!web &&
          item(FolderPlus, 'New folder in here…', () =>
            useStore
              .getState()
              .openDialog({ type: 'mail-folder', mailbox: f.mailbox_id, parent: f.id }),
          )}
        {openNodes.length > 0 &&
          item(ChevronsDownUp, 'Close all folders', () => {
            setOpen(Object.fromEntries(openNodes.map((n) => [folderStateKey(n), false])))
          })}
      </ContextMenu>
    ),
  }
}

/** The folders of a mailbox, those inside others too. */
export function Folders({
  mailbox,
  current,
  whole = false,
  onChoose,
}: {
  mailbox: string
  current: string | null
  /** With the inbox, also when no row above the folders stands for it. */
  whole?: boolean
  onChoose?: () => void
}) {
  const folders = useStore((s) => s.mail.folders[mailbox])
  const problem = useStore((s) => s.mail.folderProblems[mailbox])
  const here = useStore((s) => !s.mail.page && s.mail.view.mailbox === mailbox)
  const open = useFolders((s) => s.open)
  const dragging = useFolders((s) => s.drag?.mailbox === mailbox)
  const pins = useFolders((s) => s.pins)
  const [find, setFind] = useState('')
  const { onMenu, menu } = useFolderMenu()
  const tree = useMemo(() => {
    const roots = folderTree(folders ?? [])
    // Without folders in it, the inbox is the row of the mailbox itself.
    return whole || onChoose || dragging || inboxHasFolders(folders)
      ? roots
      : roots.filter((n) => n.folder?.role !== 'inbox')
  }, [folders, whole, onChoose, dragging])

  // A folder that was opened from another place shows where it is.
  useEffect(() => {
    if (!current) return
    const node = allFolders(tree).find((n) => n.key === current)
    const state = isOpen(useFolders.getState().open)
    const closed = node ? foldersAbove(node).filter((n) => !state(n)) : []
    if (closed.length > 0)
      useFolders
        .getState()
        .setOpen(Object.fromEntries(closed.map((n) => [folderStateKey(n), true])))
    // Not when the tree changes: then a folder that somebody closed would open again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, !!folders])

  if (!folders)
    return (
      <div className="box-folders box-none" role="status">
        {problem ? (
          <>
            <span title={td(problem)}>Could not load the folders</span>{' '}
            <button
              className="link-btn"
              onClick={() => void useStore.getState().loadMailFolders(mailbox)}
            >
              Try again
            </button>
          </>
        ) : (
          'Loading the folders…'
        )}
      </div>
    )
  const words = find.trim()
  const rows = words ? findFolders(tree, words) : folderRows(tree, isOpen(open))
  const pinned =
    onChoose && !words && pins.length
      ? allFolders(tree).filter((n) =>
          pins.some((p) => p.mailbox === mailbox && p.folder === n.folder?.id),
        )
      : []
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
                if (isComposing(e.nativeEvent)) return
                if (e.key === 'Escape' && find) {
                  e.stopPropagation()
                  setFind('')
                } else if (e.key === 'Enter' && words && rows[0]?.folder) {
                  openFolder(rows[0].folder)
                  setFind('')
                  onChoose?.()
                }
              }}
            />
          </li>
        )}
        {pinned.length > 0 && <li className="section-label">Pinned</li>}
        {pinned.map((n) => (
          <Row
            key={`pin:${n.key}`}
            node={n}
            depth={0}
            current={false}
            onMenu={onMenu}
            onChoose={onChoose}
          />
        ))}
        {pinned.length > 0 && <li className="menu-sep" role="separator" />}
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
            onChoose={onChoose}
          />
        ))}
        {words && rows.length === 0 && <li className="box-none">No folder with that name</li>}
      </ul>
      {menu}
    </>
  )
}

/** In narrow windows the side bar has room for mailbox icons only. */
export function FolderPicker({ box, current }: { box: Mailbox; current: string | null }) {
  const label = `Folders in ${box.name}`
  return (
    <Popover
      align="start"
      label={label}
      className="mail-folder-picker scroll"
      trigger={(p) => (
        <button className="icon-btn small" aria-label={label} title={label} {...p}>
          <FolderOpen size={17} aria-hidden="true" />
        </button>
      )}
    >
      {(close) => (
        <>
          <div className="section-label truncate">
            <bdi>{box.name}</bdi>
          </div>
          <Folders mailbox={box.id} current={current} onChoose={close} />
        </>
      )}
    </Popover>
  )
}

/** Folders of any mailbox that somebody wants close by. */
export function PinnedFolders() {
  const pins = useFolders((s) => s.pins)
  const folders = useStore((s) => s.mail.folders)
  const boxes = useStore((s) => s.mail.boxes)
  const place = useStore((s) => (s.mail.page || s.mail.view.inPage ? null : s.mail.view))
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
            key={`${box.id}:${folder.id}`}
            folder={folder}
            mark={boxes.length > 1 ? <BoxMark box={box} size={18} /> : null}
            box={box.name}
            current={
              place?.mailbox === box.id &&
              place.folder === (folder.role === 'inbox' ? null : folder.id)
            }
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
  const count = useFolderCount(f)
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
