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

interface FolderState {
  /** Only what somebody opened or closed; the inbox starts open, the rest closed. */
  open: Record<string, boolean>
  pins: readonly PinnedFolder[]
  /** The places below the mailboxes, such as the outbox and the rules, are open. */
  places: boolean
  /** Mail that is being dragged. Without a mailbox it is of several, and fits in no folder. */
  drag: { ids: readonly string[]; mailbox: string | null } | null
  setOpen(changes: Record<string, boolean>): void
  togglePin(pin: PinnedFolder): void
  setPlaces(places: boolean): void
  setDrag(drag: FolderState['drag']): void
}

function load(): Pick<FolderState, 'open' | 'pins' | 'places'> {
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
    }
  } catch {
    return { open: {}, pins: [], places: false }
  }
}

export const useFolders = create<FolderState>()((set, get) => {
  const keep = (change: Partial<Pick<FolderState, 'open' | 'pins' | 'places'>>): void => {
    set(change)
    const { open, pins, places } = get()
    try {
      localStorage.setItem(KEY, JSON.stringify({ open, pins, places }))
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
    setDrag: (drag) => set({ drag }),
  }
})
