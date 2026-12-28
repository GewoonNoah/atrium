import { create } from 'zustand'

/** Which folders are open, which stand on top and whether the other places show. It is about this screen, so it does not sync. */
const KEY = 'atrium.mail.folders'

export interface PinnedFolder {
  mailbox: string
  folder: string
}

/** Outlook uses a path such as "Archive" as the id, which other mailboxes can have too. */
export const samePin = (a: PinnedFolder, b: PinnedFolder): boolean =>
  a.mailbox === b.mailbox && a.folder === b.folder

/** All inboxes, which open and close as a mailbox does. */
export const ALL_TOGETHER = ''

type Kept = 'open' | 'pins' | 'places' | 'shut' | 'folded'

interface FolderState {
  /** Only what somebody opened or closed; the inbox starts open, the rest closed. */
  open: Record<string, boolean>
  pins: readonly PinnedFolder[]
  /** The places below the mailboxes, such as the outbox and the rules, are open. */
  places: boolean
  /** The mailbox on the screen, or ALL_TOGETHER, when somebody closed it in the side bar. */
  shut: string | null
  /** The sections that somebody closed in the overview of a phone, by mailbox or ALL_TOGETHER. */
  folded: readonly string[]
  /** Mail that is being dragged. Without a mailbox it is of several, and fits in no folder. */
  drag: { ids: readonly string[]; mailbox: string | null } | null
  setOpen(changes: Record<string, boolean>): void
  togglePin(pin: PinnedFolder): void
  setPlaces(places: boolean): void
  setShut(shut: string | null): void
  toggleFold(id: string): void
  setDrag(drag: FolderState['drag']): void
}

function load(): Pick<FolderState, Kept> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<FolderState>
    return {
      open: Object.fromEntries(
        Object.entries(raw.open ?? {}).filter(([, v]) => typeof v === 'boolean'),
      ),
      pins: Array.isArray(raw.pins)
        ? raw.pins.filter(
            (p) => typeof p?.mailbox === 'string' && typeof (p.folder as unknown) === 'string',
          )
        : [],
      places: raw.places === true,
      shut: typeof raw.shut === 'string' ? raw.shut : null,
      folded: Array.isArray(raw.folded) ? raw.folded.filter((id) => typeof id === 'string') : [],
    }
  } catch {
    return { open: {}, pins: [], places: false, shut: null, folded: [] }
  }
}

export const useFolders = create<FolderState>()((set, get) => {
  const keep = (change: Partial<Pick<FolderState, Kept>>): void => {
    set(change)
    const { open, pins, places, shut, folded } = get()
    try {
      localStorage.setItem(KEY, JSON.stringify({ open, pins, places, shut, folded }))
    } catch {
      // Storage may be unavailable; it then lasts for this session only.
    }
  }
  return {
    ...load(),
    drag: null,
    setOpen: (changes) => keep({ open: { ...get().open, ...changes } }),
    togglePin: (pin) => {
      const { pins } = get()
      const rest = pins.filter((p) => !samePin(p, pin))
      keep({ pins: rest.length < pins.length ? rest : [...pins, pin] })
    },
    setPlaces: (places) => keep({ places }),
    setShut: (shut) => keep({ shut }),
    toggleFold: (id) => {
      const { folded } = get()
      keep({ folded: folded.includes(id) ? folded.filter((f) => f !== id) : [...folded, id] })
    },
    setDrag: (drag) => set({ drag }),
  }
})
