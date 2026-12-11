import { removalWithoutRestore } from './syncRemovals.ts'
import { clearProfiles, installProfiles, profileRevision } from './profiles.ts'
import type { Profile } from '@doggynote/core'
import { createSignal } from 'solid-js'
import { isArea, isAreaItem, orderedAreaChanges, type Obj, type Card } from '@doggynote/core'
import { repairAreaRemovals, detachLockedCreates } from './areas.ts'
import * as doc from './doc.ts'
import * as idb from './idb.ts'
import { ApiError, api } from './api.ts'
import { accessRevision, canEditBoard, refreshAccess } from './access.ts'
import { loadRecovery, preserveActiveEdit, preserveDenied } from './recovery.ts'
import { cancelEdit, editingId } from './ui.ts'
import { SIZES, repairImage, localBlob, markUploaded, onAssetQueued, pendingUploads, type AssetSize } from './assets.ts'
import { showToast } from './toast.ts'
import { COPY } from '@doggynote/theme'
import { PUSH_CHUNK, budgetChanges } from './pushBudget.ts'
import { shouldPoll } from './activity.ts'

// Background sync: upload images, push queued patches, then pull everything
// newer than our cursor. Runs on every local change (debounced), on focus, when
// the network returns, and every 10 s while the window is in use (state/activity.ts).

export type SyncState = 'idle' | 'syncing' | 'offline' | 'error' | 'signed-out'
// Starts as 'syncing': until the first round finishes, "Synced" would be a lie.
export const [syncState, setSyncState] = createSignal<SyncState>('syncing')
export const [pendingCount, setPendingCount] = createSignal(0)
export const [lastError, setLastError] = createSignal<string | null>(null)
export const [lastSyncAt, setLastSyncAt] = createSignal<number | null>(null)
export const [pendingUploadsCount, setPendingUploadsCount] = createSignal(0)

const POLL_MS = 10_000
// While the board's live room is connected it announces changes, so polling is only a backstop
// (other boards, access changes). Each poll costs a D1 access check.
const LIVE_POLL_MS = 60_000

let cursor = 0
let running: Promise<void> | null = null
let again = false
let pushWhileUploading: (() => void) | null = null
let pushTimer: ReturnType<typeof setTimeout> | null = null
let onSignedOut: (() => void) | null = null
let syncedAccessRevision = ''
let roomLive = false
let initialReadDone: (() => void) | null = null

function finishInitialRead() {
  initialReadDone?.()
  initialReadDone = null
}

/** Set by realtime: a connected room pushes `changed`, so the poll can slow down. */
export function setRoomLive(live: boolean) { roomLive = live }

class IncompleteImage extends Error {}
export const [damagedImage, setDamagedImage] = createSignal<string | null>(null)

export async function repairDamagedImage(id: string, file: File) {
  if (!(await pendingUploads()).includes(id)) return
  const card = Object.values(doc.objs).find((object): object is Card<'image'> =>
    object.kind === 'card' && object.type === 'image' && (object as Card<'image'>).content?.assetId === id)
  await repairImage(id, file, card?.content)
  await syncNow()
}

async function uploadAssets() {
  const uploads = await pendingUploads()
  setPendingUploadsCount(uploads.length)
  if (damagedImage() && !uploads.includes(damagedImage()!)) setDamagedImage(null)
  let firstError: unknown
  for (const id of uploads) {
    try {
      for (const size of Object.keys(SIZES) as AssetSize[]) {
        const blob = await localBlob(id, size)
        if (!blob) {
          // Early versions produced only thumb, medium and full. A modern
          // card advertising small still needs its small rendition.
          if (size === 'small') {
            const usesSmall = Object.values(doc.objs).some(object => {
              if (object.kind !== 'card' || object.type !== 'image') return false
              const content = (object as Card<'image'>).content
              return content?.assetId === id && Array.isArray(content.sizes) && content.sizes.includes('small')
            })
            if (!usesSmall) continue
          }
          setDamagedImage(previous => previous ?? id)
          throw new IncompleteImage('An image is missing a local copy. Choose the original image to finish its upload.')
        }
        await api(`/api/assets/${id}/${size}`, { method: 'PUT', signal: AbortSignal.timeout(30_000), body: blob, headers: { 'content-type': blob.type } })
      }
      await markUploaded(id)
      if (damagedImage() === id) setDamagedImage(null)
      setPendingUploadsCount((count) => Math.max(0, count - 1))
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) throw error
      firstError ??= error
    }
  }
  return firstError
}

/** A large or stalled photo batch can take minutes. Continue pushing unrelated
 * edits during its PUTs. Serialize pushes, and join them before the final pull. */
async function uploadWithEdits() {
  let writing: Promise<void> | undefined
  let changed = false
  let writeError: unknown
  pushWhileUploading = () => {
    if (writeError) return
    changed = true
    writing ??= (async () => {
      do {
        changed = false
        await push()
      } while (changed)
    })().catch(error => { writeError = error }).finally(() => { writing = undefined })
  }
  try { return await uploadAssets() }
  finally {
    pushWhileUploading = null
    await writing
    if (writeError) throw writeError
  }
}

async function readyChanges() {
  // Snapshot the outbox first. An import writes its upload marker before creating
  // the card, including imports that finish while a previous push is in flight.
  const changes = doc.pendingOutbox()
  if (!changes.length) return changes
  const queued = new Set(await pendingUploads())
  if (!queued.size) return changes
  const held = new Set<string>()
  for (const { id } of changes) {
    const card = doc.base(id)
    if (card?.kind === 'card' && card.type === 'image' && queued.has((card as Card<'image'>).content?.assetId)) held.add(id)
  }
  return changes.filter(({ id }) => {
    const object = doc.base(id)
    if (object?.kind === 'comment' || object?.kind === 'stroke') return !held.has(object.cardId)
    if (object?.kind === 'connection') return !held.has(object.from) && !held.has(object.to)
    return !held.has(id)
  })
}

async function push() {
  let conflictRetries = 0
  for (;;) {
    repairAreaRemovals()
    await doc.flush()
    // One request carries at most PUSH_CHUNK changes and about 2000 keys: a table's fields go
    // over consecutive pushes, and ackOutbox below removes only what each one carried.
    const { send: pending, complete } = budgetChanges(orderedAreaChanges(await readyChanges(), doc.get))
    if (!pending.length) return
    try {
      const res = await api<{ detachedIds?: string[] }>('/api/sync', { method: 'POST', json: { changes: pending.map((p) => ({ id: p.id, patch: { ...p.patch, id: p.id } })) } })
      // The server unsynced a note you can't edit everywhere; it keeps your edit.
      if (res?.detachedIds?.length) showToast(COPY.synced.detached, 7000)
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && Array.isArray(error.details.deniedIds)) {
        await preserveDenied(error.details.deniedIds as string[], error.message)
        await refreshAccess()
        continue
      }
      if (error instanceof ApiError && error.status === 409 && Array.isArray(error.details.lockedCreateIds)) {
        if (++conflictRetries > 3) throw error
        await pull()
        detachLockedCreates(error.details.lockedCreateIds as string[])
        await doc.flush()
        continue
      }
      if (error instanceof ApiError && error.status === 409 && Array.isArray(error.details.areaConflictIds)) {
        if (++conflictRetries > 3) throw error
        await pull()
        await stageAreaTransfers(error.details.areaConflictIds as string[])
        repairAreaRemovals()
        await doc.flush()
        continue
      }
      if (error instanceof ApiError && error.status === 409) {
        await refreshAccess()
        again = true
      }
      throw error
    }
    doc.ackOutbox(pending)
    conflictRetries = 0
    setPendingCount(doc.outboxSize())
    if (complete) return
  }
}

const writable = (object: Obj) => canEditBoard(object.kind === 'board' ? object.id : object.boardId)
type SyncPull = { profiles?: Profile[]; profileRevision?: string; objects: Obj[]; cursor: number; more: boolean; epoch: string; accessRevision: string; reset: boolean }

/** A large cross-board move cannot move a parent and all its references in one
 * 200-row push. Detach source references first, keeping the intended destination
 * fields durably queued. Repeating or restarting either phase is safe. */
async function stageAreaTransfers(ids: string[]) {
  const moving = new Map(ids.flatMap(id => {
    const area = doc.get(id)
    const pending = doc.pendingOutbox().find(change => change.id === id)
    return isArea(area) && !area.deletedAt && !area.purged && pending?.patch && 'boardId' in pending.patch ? [[id, area] as const] : []
  }))
  if (!moving.size) return
  const remote = new Map<string, Obj>()
  let since = 0
  for (;;) {
    const res = await api<SyncPull>(`/api/sync?since=${since}&accessRevision=${encodeURIComponent(accessRevision())}&profileRevision=${encodeURIComponent(profileRevision())}`)
    for (const object of res.objects) if (!(object as { hidden?: boolean }).hidden) remote.set(object.id, object)
    if (!res.more) break
    since = res.cursor
  }
  const detaches: { id: string; patch: Partial<Obj> }[] = []
  for (const [id, destination] of moving) {
    const source = remote.get(id)
    if (!isArea(source) || source.boardId === destination.boardId) continue
    for (const member of remote.values()) {
      if (!isAreaItem(member) || member.areaId !== id || member.boardId !== source.boardId || member.purged) continue
      const intended = doc.get(member.id)
      if (isAreaItem(intended) && intended.boardId === destination.boardId && intended.areaId === id) {
        doc.checkpoint(intended.id, { boardId: intended.boardId, areaId: id, x: intended.x, y: intended.y })
      }
      detaches.push({ id: member.id, patch: { areaId: null, x: source.x + member.x, y: source.y + member.y } })
    }
  }
  await doc.flush()
  for (let i = 0; i < detaches.length; i += PUSH_CHUNK) {
    // These are intermediate wire changes: ack only the final queued intent.
    await api('/api/sync', { method: 'POST', json: { changes: detaches.slice(i, i + PUSH_CHUNK) } })
  }
  await pull()
}

async function pull() {
  let snapshot: Obj[] | null = null
  let snapshotRevision: string | null = null
  for (;;) {
    const revision: string = snapshotRevision ?? syncedAccessRevision
    const res: SyncPull = await api<SyncPull>(`/api/sync?since=${cursor}&accessRevision=${encodeURIComponent(revision)}&profileRevision=${encodeURIComponent(profileRevision())}`)
    const known = await idb.get<string>('meta', 'epoch')
    if (known !== res.epoch) {
      const stale = known !== undefined || cursor > 0
      if (stale) {
        await preserveDenied(doc.pendingOutbox().map((change) => change.id), 'The server database changed. These local edits were preserved for recovery.')
        // Keep recovery records while replacing stale objects and the old queue.
        cursor = 0
        syncedAccessRevision = ''
        snapshot = null
        snapshotRevision = null
      }
      await idb.put('meta', 'epoch', res.epoch)
      if (stale) continue
    }
    if ((!snapshot && res.reset) || (snapshotRevision && snapshotRevision !== res.accessRevision)) {
      snapshot = []
      snapshotRevision = res.accessRevision
      cursor = 0
      if (accessRevision() !== res.accessRevision) await refreshAccess()
      continue
    }
    const queued = new Map(doc.pendingOutbox().map((change) => [change.id, change.patch]))
    const removed = res.objects.filter(object => removalWithoutRestore(object, queued.get(object.id))).map(object => object.id)
    // A moved/private or removed row can arrive before a queued write is tried.
    // Preserve inactive drafts too, before receiveRemote drops the local copy.
    await preserveDenied(removed, 'This object was removed or moved out of your access. Your unsent edits are preserved here.')
    const active = editingId()
    if (active && removed.includes(active)) {
      await preserveActiveEdit(active, 'This note was removed while you were editing. Your text is preserved here.')
      cancelEdit()
    }
    if (snapshot) snapshot.push(...res.objects.filter((object) => !(object as { hidden?: boolean }).hidden))
    else doc.receiveRemote(res.objects)
    cursor = res.cursor
    if (res.more) continue
    if (snapshot) {
      if (accessRevision() !== res.accessRevision) { snapshot = []; snapshotRevision = accessRevision(); cursor = 0; continue }
      const editing = editingId()
      const editingCard = doc.getCard(editing)
      const editingTarget = editingCard?.type === 'board' ? doc.getBoard((editingCard.content as { boardId: string }).boardId) : undefined
      if (editing && doc.base(editing) && (!writable(doc.base(editing)!) || (editingTarget && !writable(editingTarget)))) {
        await preserveActiveEdit(editing, 'Access was removed while you were editing. Your text is preserved here.')
        const card = doc.getCard(editing)
        if (card?.type === 'board') await preserveActiveEdit((card.content as { boardId: string }).boardId, 'Board access changed during renaming.')
        cancelEdit()
      }
      const denied = doc.pendingOutbox().filter((change) => {
        const object = doc.base(change.id)
        return object && !writable(object)
      }).map((change) => change.id)
      await preserveDenied(denied, 'Your access to this board changed. Download these edits to keep a copy.')
      doc.reconcileSnapshot(snapshot, writable)
    }
    if (res.profiles) installProfiles(res.profiles, true, res.profileRevision)
    syncedAccessRevision = res.accessRevision
    await doc.settleNoteCompositions()
    await doc.flush()
    await idb.putMany('meta', [['cursor', cursor], ['syncedAccessRevision', syncedAccessRevision]])
    return
  }
}

async function runOnce() {
  setSyncState('syncing')
  try {
    await doc.flush()
    await refreshAccess()
    // Reconcile permissions before replaying offline writes.
    await pull()
    // Opening a board needs its authorized snapshot, not every queued image's
    // bytes. A large photo drop can take minutes to upload after a restart.
    finishInitialRead()
    await push()
    const uploadError = await uploadWithEdits()
    await push()
    await pull()
    if (uploadError) throw uploadError
    setLastError(null)
    setLastSyncAt(Date.now())
    setSyncState('idle')
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      if (e.details.reason === 'account_changed') {
        location.reload()
        return
      }
      clearProfiles()
      setSyncState('signed-out')
      onSignedOut?.()
    } else if (e instanceof ApiError || e instanceof IncompleteImage) {
      setLastError(e.message)
      setSyncState('error')
    } else {
      setSyncState('offline')
    }
  } finally {
    // A failed/offline first read must also let startup show its local fallback
    // and save status, just as a failed complete first round did before.
    finishInitialRead()
    setPendingCount(doc.outboxSize())
  }
}

/** Sync now. Concurrent calls coalesce into one follow-up run. */
export function syncNow(): Promise<void> {
  if (running) {
    again = true
    pushWhileUploading?.()
    return running
  }
  running = (async () => {
    do {
      again = false
      await runOnce()
    } while (again)
  })().finally(() => (running = null))
  return running
}

function schedulePush() {
  setPendingCount(doc.outboxSize())
  if (pushTimer) clearTimeout(pushTimer)
  pushTimer = setTimeout(() => void syncNow(), 100)
}

/** `ready` settles after the first read (or its failure), `first` after the full
 * round including uploads; `fresh` means this device never synced. */
export async function startSync(opts: { onSignedOut: () => void }): Promise<{ ready: Promise<void>; first: Promise<void>; fresh: boolean }> {
  onSignedOut = opts.onSignedOut
  cursor = (await idb.get<number>('meta', 'cursor')) ?? 0
  syncedAccessRevision = (await idb.get<string>('meta', 'syncedAccessRevision')) ?? ''
  await loadRecovery()
  const fresh = cursor === 0
  const ready = new Promise<void>((resolve) => { initialReadDone = resolve })
  doc.onOutbox(schedulePush)
  onAssetQueued(schedulePush)
  window.addEventListener('online', () => void syncNow())
  window.addEventListener('focus', () => void syncNow())
  setInterval(() => {
    if (!shouldPoll()) return
    if (roomLive && Date.now() - (lastSyncAt() ?? 0) < LIVE_POLL_MS - POLL_MS / 2) return
    void syncNow()
  }, POLL_MS)
  return { ready, first: syncNow(), fresh }
}
