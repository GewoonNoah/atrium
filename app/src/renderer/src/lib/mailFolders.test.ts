import { describe, expect, it, vi } from 'vitest'
import type { MailFolder, MailRole } from '@/api/mail'
import {
  allFolders,
  findFolders,
  folderLabel,
  folderRows,
  folderStateKey,
  foldersAbove,
  folderTree,
  inboxHasFolders,
  unreadInside,
} from './mailFolders'
import { useFolders } from '../store/mailFolders'

const folder = (name: string, unread = 0, role?: MailRole): MailFolder => ({
  id: `f-${name}`,
  mailbox_id: 'b',
  name,
  role,
  unread,
  total: unread,
})

const list = [
  folder('INBOX', 3, 'inbox'),
  folder('Drafts', 2, 'drafts'),
  folder('Deleted', 9, 'trash'),
  folder('Deleted / Strato', 4),
  folder('Deleted / Bever', 1),
  folder('Inbox / Infaris', 1),
  folder('Inbox / Infaris / Alerts', 734),
  folder('Clients / Map 10', 1),
  folder('Clients / Map 9'),
]
const shape = (nodes = folderTree(list)): unknown =>
  nodes.map((n) => (n.children.length ? [n.label, shape(n.children)] : n.label))

describe('the folders of a mailbox', () => {
  it('keeps the inbox first when cached Outlook folders arrive in another order', () => {
    const folders = [
      folder('Archiveren', 0, 'archive'),
      folder('Concepten', 0, 'drafts'),
      folder('Inbox', 3, 'inbox'),
      folder('Verzonden', 0, 'sent'),
    ]
    expect(folderTree(folders).map((n) => n.folder?.role)).toEqual([
      'inbox',
      'drafts',
      'sent',
      'archive',
    ])
  })

  it('keeps pins and expanded folders separate for identical Outlook paths', () => {
    const path = 'Inbox > Customers'
    const keys = ['work', 'home'].map((mailbox) => {
      const f = { ...folder('Customers'), id: path, mailbox_id: mailbox }
      useFolders.getState().togglePin({ mailbox, folder: path })
      return folderStateKey(folderTree([f])[0]!)
    })
    expect(keys[0]).not.toBe(keys[1])
    expect(useFolders.getState().pins).toHaveLength(2)
    useFolders.getState().togglePin({ mailbox: 'work', folder: path })
    expect(useFolders.getState().pins).toEqual([{ mailbox: 'home', folder: path }])
    useFolders.getState().togglePin({ mailbox: 'home', folder: path })
  })

  it('remember that the mailbox on the screen was closed, next to what else is kept', () => {
    const saved = vi.fn<(key: string, value: string) => void>()
    vi.stubGlobal('localStorage', { setItem: saved })
    const kept = (): unknown => JSON.parse(saved.mock.lastCall?.[1] ?? '{}')
    useFolders.getState().setShut('work')
    expect(kept()).toMatchObject({ shut: 'work', pins: [], places: false })
    useFolders.getState().setShut(null)
    expect(kept()).toMatchObject({ shut: null })
    vi.unstubAllGlobals()
  })

  it('are inside each other, also when the one around them is not in the list', () => {
    expect(shape()).toEqual([
      ['Inbox', [['Infaris', ['Alerts']]]],
      'Drafts',
      ['Trash', ['Bever', 'Strato']],
      ['Clients', ['Map 9', 'Map 10']],
    ])
    const clients = folderTree(list).at(-1)
    expect(clients?.folder).toBeNull()
    expect(clients?.key).toBe('b:Clients')
  })

  it('show only what is open', () => {
    const rows = folderRows(folderTree(list), (n) => n.key === 'f-INBOX')
    expect(rows.map((n) => [n.label, n.depth])).toEqual([
      ['Inbox', 0],
      ['Infaris', 1],
      ['Drafts', 0],
      ['Trash', 0],
      ['Clients', 0],
    ])
  })

  it('count what is unread inside, but not in the trash', () => {
    const counts = Object.fromEntries(folderTree(list).map((n) => [n.label, unreadInside(n)]))
    expect(counts).toEqual({ Inbox: 735, Drafts: 0, Trash: 0, Clients: 1 })
  })

  it('are found by their own name, with the ones around them to choose between', () => {
    const find = (words: string) => findFolders(folderTree(list), words).map((n) => n.label)
    expect(find('alert')).toEqual(['Alerts'])
    expect(find('infaris')).toEqual(['Infaris'])
    expect(find('infaris al')).toEqual(['Alerts'])
    expect(find('clients')).toEqual([])
  })

  it('know where they are', () => {
    const alerts = allFolders(folderTree(list)).find((n) => n.label === 'Alerts')
    expect(alerts && foldersAbove(alerts).map((n) => n.label)).toEqual(['Inbox', 'Infaris'])
    expect(folderLabel(folder('Inbox / Infaris / Alerts'))).toBe('Alerts')
    expect(folderLabel(folder('Deleted', 0, 'trash'))).toBe('Trash')
    expect(inboxHasFolders(list)).toBe(true)
    expect(inboxHasFolders([folder('INBOX', 0, 'inbox'), folder('Clients')])).toBe(false)
  })
})
