import { Group, Row } from '../settings-parts/kit'
import { useSyncUnavailable } from './syncState'

/** What a settings page shows while the core has not said how sync is doing, or has no sync. */
export function SyncNotReady() {
  if (!useSyncUnavailable()) return <span className="spinner" role="status" aria-label="Loading" />
  return (
    <Group>
      <Row
        title="Sync is not available"
        hint="This version of the Atrium core does not have account and sync. Everything else works as usual."
      />
    </Group>
  )
}
