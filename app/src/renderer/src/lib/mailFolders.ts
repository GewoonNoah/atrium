import type { MailFolder, MailRole } from '@/api/mail'
import { folderName } from './mail'

/**
 * The folders of a mailbox as a tree. The core gives each folder with its whole path as a name,
 * "Clients / Halden / Invoices"; a folder that only holds others can be missing in the list.
 */
export interface FolderNode {
  /** The id of the folder, or its path when the server does not list it. */
  key: string
  label: string
  folder: MailFolder | null
  depth: number
  parent: FolderNode | null
  children: FolderNode[]
}

const SEP = ' / '

/** "INBOX" and "Inbox" are the same folder; other names can differ in their capitals. */
const keyOf = (parts: readonly string[]): string =>
  [/^inbox$/i.test(parts[0] ?? '') ? 'INBOX' : parts[0], ...parts.slice(1)].join(SEP)

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

// The order of IMAP folders, also when Outlook returns its folders in alphabetical order.
const rank: Record<MailRole, number> = {
  inbox: 0,
  drafts: 1,
  sent: 2,
  archive: 3,
  junk: 4,
  trash: 5,
}

/** A web folder id is a path within one mailbox. Keep the two trees independent. */
export const folderStateKey = (n: FolderNode): string =>
  n.folder ? `${n.folder.mailbox_id}:${n.key}` : n.key

export function folderTree(folders: readonly MailFolder[]): FolderNode[] {
  const roots: FolderNode[] = []
  const nodes = new Map<string, FolderNode>()
  const place = (parts: string[]): FolderNode => {
    const path = keyOf(parts)
    const had = nodes.get(path)
    if (had) return had
    const parent = parts.length > 1 ? place(parts.slice(0, -1)) : null
    const node: FolderNode = {
      key: `${folders[0]?.mailbox_id ?? ''}:${path}`,
      label: parts.at(-1) ?? path,
      folder: null,
      depth: parent ? parent.depth + 1 : 0,
      parent,
      children: [],
    }
    nodes.set(path, node)
    ;(parent?.children ?? roots).push(node)
    return node
  }
  for (const f of folders) {
    const node = place(f.name.split(SEP))
    node.folder = f
    node.key = f.id
    if (f.role) node.label = folderName(f)
  }
  const sort = (list: FolderNode[]): void => {
    const at = (n: FolderNode): number => (n.folder?.role ? rank[n.folder.role] : Infinity)
    list.sort((a, b) => {
      const [x, y] = [at(a), at(b)]
      return x === y ? byName.compare(a.label, b.label) : x - y
    })
    for (const n of list) sort(n.children)
  }
  sort(roots)
  return roots
}

/** The rows on screen, from top to bottom. */
export function folderRows(
  roots: readonly FolderNode[],
  isOpen: (n: FolderNode) => boolean,
): FolderNode[] {
  return roots.flatMap((n) => [n, ...(isOpen(n) ? folderRows(n.children, isOpen) : [])])
}

export const allFolders = (roots: readonly FolderNode[]): FolderNode[] =>
  folderRows(roots, () => true)

/** The folders a folder is in, from the outside in. */
export function foldersAbove(n: FolderNode): FolderNode[] {
  return n.parent ? [...foldersAbove(n.parent), n.parent] : []
}

/** What the number beside a folder says. The total of drafts says more than which are unread. */
export function folderCount({ role, total, unread }: MailFolder): number {
  if (role === 'drafts') return total
  return role === 'sent' || role === 'trash' ? 0 : unread
}

/** Unread mail in the folders inside one. What was thrown away does not ask for attention. */
export function unreadInside(n: FolderNode): number {
  const role = n.folder?.role
  if (role === 'trash' || role === 'junk') return 0
  return n.children.reduce(
    (sum, c) => sum + (c.folder ? folderCount(c.folder) : 0) + unreadInside(c),
    0,
  )
}

/** The name of a folder without the ones it is in. */
export const folderLabel = (f: MailFolder): string =>
  f.role ? folderName(f) : (f.name.split(SEP).at(-1) ?? f.name)

/** With folders in the inbox, the inbox is a row of its own above them. */
export const inboxHasFolders = (folders: readonly MailFolder[] | undefined): boolean =>
  !!folders?.some((f) => /^inbox \/ /i.test(f.name))

export function findFolders(roots: readonly FolderNode[], words: string): FolderNode[] {
  const parts = words.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return allFolders(roots).filter((n) => {
    if (!n.folder) return false
    const text = [...foldersAbove(n), n].map((x) => x.label.toLowerCase())
    // At least one word is about the folder itself, or everything inside it would be found too.
    return (
      parts.every((p) => text.some((t) => t.includes(p))) &&
      parts.some((p) => text.at(-1)?.includes(p))
    )
  })
}
