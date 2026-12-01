import type { Capture } from './protocol.ts'
import type { AssetSize } from '@doggynote/browser-images'

export type Draft = { capture: Capture; renditions?: { size: AssetSize; blob: Blob }[] }
let database: Promise<IDBDatabase> | undefined
function db() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('doggynote-clipper', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('drafts')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => { database = undefined; reject(request.error) }
  })
}
async function transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await db()
  return new Promise((resolve, reject) => {
    const tx = database.transaction('drafts', mode), request = action(tx.objectStore('drafts'))
    tx.oncomplete = () => resolve(request.result)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error || new Error('Could not preserve your capture. Free some disk space and try again.'))
  })
}
export const getDraft = () => transaction<Draft | undefined>('readonly', (store) => store.get('current'))
type DraftInfo = { capture: Capture; hasPreview: boolean }
const infoOf = (draft: Draft): DraftInfo => ({ capture: draft.capture, hasPreview: !!draft.renditions?.length })
function writeDraft(store: IDBObjectStore, draft: Draft) {
  store.put(infoOf(draft), 'info')
  return store.put(draft, 'current')
}
// Old installations hold only "current". Backfill its summary in the same
// transaction as the read so a simultaneous capture cannot leave stale metadata.
export async function getDraftInfo(): Promise<DraftInfo | undefined> {
  let info = await transaction<DraftInfo | undefined>('readonly', store => store.get('info'))
  if (info) return info
  await transaction('readwrite', store => {
    const request = store.get('info')
    request.onsuccess = () => {
      info = request.result
      if (info) return
      const old = store.get('current')
      old.onsuccess = () => {
        if (old.result) { info = infoOf(old.result); store.put(info, 'info') }
      }
    }
    return request
  })
  return info
}
export const putDraft = (draft: Draft) => transaction('readwrite', store => writeDraft(store, draft))
export const clearDraft = () => transaction('readwrite', (store) => store.clear())
/** Compare and write in one transaction, so a concurrent disconnect cannot resurrect a draft. */
export async function updateDraftIfCurrent(draft: Draft, expectedId = draft.capture.id) {
  const previous = await transaction<Draft | undefined>('readwrite', (store) => {
    const request = store.get('current')
    request.onsuccess = () => { if (request.result?.capture.id === expectedId) writeDraft(store, draft) }
    return request
  })
  return previous?.capture.id === expectedId
}
