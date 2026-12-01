import { outboxSize } from './doc.ts'
import { syncNow } from './sync.ts'

/** A measured height may land while a sync push is in flight. Drain that follow-up too. */
export async function syncPendingChanges() {
  for (let attempt = 0; attempt < 4; attempt++) {
    await syncNow()
    if (!outboxSize()) return
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  }
  throw new Error('Your local changes are waiting to sync. Reconnect and try again. Your edits are preserved.')
}
