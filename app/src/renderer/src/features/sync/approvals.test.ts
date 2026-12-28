import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AtriumClient } from '@/api/client'
import { setClient } from '@/api/session'
import type { SyncStatus } from '@/api/types'
import { resetSyncStateForTests, setSyncStatus } from './syncState'

const app = { streamOpen: false }
vi.mock('@/store', () => ({ useStore: { getState: () => app } }))
const { useApprovals } = await import('./approvals')

const signedIn = { signed_in: true, state: 'idle' } as unknown as SyncStatus
const signedOut = { signed_in: false, state: 'signed_out' } as unknown as SyncStatus
const request = { id: 'a', label: 'Mac computer', ready: false }

const syncStatus = vi.fn<() => Promise<SyncStatus>>()
const syncApprovals = vi.fn(() => Promise.resolve([request]))

describe('looking for sign-in requests', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetSyncStateForTests()
    useApprovals.setState({ list: [], taken: '', later: [] })
    setClient({ syncStatus, syncApprovals } as unknown as AtriumClient)
  })

  it('finds one while the chats of the cloud cannot be reached', async () => {
    app.streamOpen = false
    syncStatus.mockResolvedValue(signedIn)
    await useApprovals.getState().look()
    expect(useApprovals.getState().list).toEqual([request])
  })

  it('sees without the stream that this computer was signed out', async () => {
    app.streamOpen = false
    setSyncStatus(signedIn)
    syncStatus.mockResolvedValue(signedOut)
    await useApprovals.getState().look()
    expect(syncApprovals).not.toHaveBeenCalled()
  })

  it('goes by what the stream told while it is open', async () => {
    app.streamOpen = true
    setSyncStatus(signedIn)
    await useApprovals.getState().look()
    expect(syncStatus).not.toHaveBeenCalled()
    expect(useApprovals.getState().list).toEqual([request])
  })
})
