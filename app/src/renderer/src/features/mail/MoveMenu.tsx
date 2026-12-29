import { Folder, FolderInput, FolderPlus } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Tick } from '@/components/Tick'
import { Popover } from '@/components/Popover'
import { isComposing } from '@/lib/keys'
import { allFolders, findFolders, foldersAbove, folderTree } from '@/lib/mailFolders'
import { webMailOf } from '@/lib/mail'
import { useStore } from '@/store'
import { ROLE_ICONS } from './folderIcons'

const FIND_FROM = 10

/** Puts mail in another folder of its mailbox. */
export function MoveMenu({
  ids,
  mailbox,
  from,
  small,
}: {
  ids: readonly string[]
  mailbox: string
  /** The folder it is in now, which is no choice. */
  from?: string
  small?: boolean
}) {
  return (
    <Popover
      label="Move to a folder"
      className="mail-move scroll"
      trigger={(p) => (
        <button
          className={`icon-btn${small ? ' small' : ''}`}
          aria-label="Move to a folder"
          title="Move to a folder"
          {...p}
        >
          <FolderInput size={small ? 16 : 17} />
        </button>
      )}
    >
      {(close) => <FolderChoices ids={ids} mailbox={mailbox} from={from} close={close} />}
    </Popover>
  )
}

/** The folders of a mailbox to put mail in. */
export function FolderChoices({
  ids,
  mailbox,
  from,
  close,
}: {
  ids: readonly string[]
  mailbox: string
  from?: string
  close: () => void
}) {
  const folders = useStore((s) => s.mail.folders[mailbox])
  // The page of a web mailbox makes its own folders.
  const web = ids.some(webMailOf)
  const [problem, setProblem] = useState(false)
  const [find, setFind] = useState('')
  useEffect(() => {
    const { mail, loadMailFolders } = useStore.getState()
    if (mail.folders[mailbox]) return
    let live = true
    void loadMailFolders(mailbox).then(
      () => live && setProblem(!useStore.getState().mail.folders[mailbox]),
    )
    return () => {
      live = false
    }
  }, [mailbox])
  const tree = useMemo(() => folderTree(folders ?? []), [folders])
  const words = find.trim()
  const list = (words ? findFolders(tree, words) : allFolders(tree)).filter(
    ({ folder: f }) => !f || (f.role !== 'drafts' && f.role !== 'sent'),
  )
  const go = (key: string): void => {
    const folder = folders?.find((f) => f.id === key)
    if (!folder || folder.id === from) return
    close()
    void useStore.getState().moveMail(ids, { folder })
  }
  return (
    <>
      {(folders?.length ?? 0) >= FIND_FROM && (
        <input
          className="input mail-move-find"
          type="search"
          autoFocus
          aria-label="Find a folder"
          placeholder="Find a folder"
          value={find}
          onChange={(e) => setFind(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || isComposing(e.nativeEvent)) return
            e.preventDefault()
            const first = list.find((n) => n.folder && n.key !== from)
            if (words && first) go(first.key)
          }}
        />
      )}
      {list.map((n) => {
        const Icon = n.folder?.role ? ROLE_ICONS[n.folder.role] : Folder
        const where = words
          ? foldersAbove(n)
              .map((x) => x.label)
              .join(' / ')
          : ''
        return (
          <button
            key={n.key}
            type="button"
            className="menu-item"
            style={words ? undefined : { paddingInlineStart: 10 + Math.min(n.depth, 6) * 16 }}
            disabled={!n.folder || n.key === from}
            title={n.folder?.name}
            onClick={() => go(n.key)}
          >
            <Icon size={15} aria-hidden="true" />
            <span className="truncate">
              <bdi>{n.label}</bdi>
            </span>
            {where && <span className="hint truncate">{where}</span>}
            <Tick />
          </button>
        )
      })}
      {words && list.length === 0 && <span className="menu-note">No folder with that name</span>}
      {!folders && (
        <span className="menu-note" role="status">
          {problem ? 'Could not load the folders' : 'Loading the folders…'}
        </span>
      )}
      {!web && (
        <>
          <div className="menu-sep" role="separator" />
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              close()
              useStore.getState().openDialog({ type: 'mail-folder', mailbox, ids })
            }}
          >
            <FolderPlus size={15} aria-hidden="true" /> New folder…
          </button>
        </>
      )}
    </>
  )
}
