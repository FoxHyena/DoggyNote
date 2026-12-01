// Minimal promise wrapper over IndexedDB. Four stores:
//   objects  – every synced Obj, keyed by id
//   outbox   – pending patches not yet acknowledged by the server, keyed by id
//   assets   – image blobs, keyed "<assetId>/<size>"
//   meta     – small values (sync cursor, session info)

const DB_NAME = 'doggynote'
const VERSION = 1
export type StoreName = 'objects' | 'outbox' | 'assets' | 'meta'

let dbp: Promise<IDBDatabase> | null = null

let databaseName = DB_NAME

function connect(name: string): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(name, VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      for (const s of ['objects', 'outbox', 'assets', 'meta']) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function open(): Promise<IDBDatabase> {
  dbp ??= connect(databaseName).catch((error: unknown) => {
    dbp = null
    throw error
  })
  return dbp
}

/** Existing installations keep their original database. Each additional account
 * gets a separate database, including after a session expires or a cookie changes. */
export async function bindAccount(owner: string, previousOwner: string | null) {
  const legacy = await connect(DB_NAME)
  let originalOwner = ''
  try {
    const tx = legacy.transaction(['meta', 'objects', 'outbox', 'assets'], 'readwrite')
    const completed = done(tx)
    const store = tx.objectStore('meta')
    const request = store.get('cacheOwner')
    request.onsuccess = () => {
      if (typeof request.result === 'string') { originalOwner = request.result; return }
      const counts = ['objects', 'outbox', 'assets', 'meta'].map(name => tx.objectStore(name).count())
      counts[counts.length - 1]!.onsuccess = () => {
        originalOwner = previousOwner ?? (counts.every(request => request.result === 0) ? owner : '')
        store.put(originalOwner, 'cacheOwner')
      }
    }
    await completed
  } finally { legacy.close() }
  const name = originalOwner === owner ? DB_NAME : `${DB_NAME}:${owner}`
  if (databaseName !== name) {
    if (dbp) (await dbp).close()
    dbp = null
    databaseName = name
  }
  return originalOwner
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = tx.onabort = () => reject(tx.error)
  })
}

export async function getAll<T>(store: StoreName): Promise<Map<string, T>> {
  const db = await open()
  const tx = db.transaction(store, 'readonly')
  const os = tx.objectStore(store)
  const out = new Map<string, T>()
  await new Promise<void>((resolve, reject) => {
    const req = os.openCursor()
    req.onsuccess = () => {
      const c = req.result
      if (!c) return resolve()
      out.set(String(c.key), c.value as T)
      c.continue()
    }
    req.onerror = () => reject(req.error)
  })
  return out
}

export async function keys(store: StoreName, prefix?: string): Promise<string[]> {
  const db = await open()
  const range = prefix ? IDBKeyRange.bound(prefix, prefix + '\uffff') : undefined
  const request = db.transaction(store).objectStore(store).getAllKeys(range)
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result.map(String))
    request.onerror = () => reject(request.error)
  })
}

export async function get<T>(store: StoreName, key: string): Promise<T | undefined> {
  const db = await open()
  const req = db.transaction(store, 'readonly').objectStore(store).get(key)
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result as T | undefined)
    req.onerror = () => reject(req.error)
  })
}

/** Write and delete many keys in one transaction. `undefined` values delete. */
export async function putMany(store: StoreName, entries: Iterable<[string, unknown]>): Promise<void> {
  const db = await open()
  const tx = db.transaction(store, 'readwrite')
  const os = tx.objectStore(store)
  for (const [k, v] of entries) {
    if (v === undefined) os.delete(k)
    else os.put(v, k)
  }
  return done(tx)
}

/** A document and the patches needed to reproduce it must survive together. */
export async function putDocument(objects: [string, unknown][], outbox: [string, unknown][]): Promise<void> {
  const db = await open()
  const tx = db.transaction(['objects', 'outbox'], 'readwrite')
  const completed = done(tx)
  for (const [name, entries] of [['objects', objects], ['outbox', outbox]] as const) {
    const store = tx.objectStore(name)
    for (const [key, value] of entries) {
      if (value === undefined) store.delete(key)
      else store.put(value, key)
    }
  }
  await completed
}

/** Publish the upload marker only when every rendition is durable. */
export async function putImage(id: string, entries: [string, unknown][]) {
  const db = await open()
  const tx = db.transaction(['assets', 'meta'], 'readwrite')
  for (const [key, blob] of entries) tx.objectStore('assets').put(blob, key)
  tx.objectStore('meta').put(true, `upload:${id}`)
  await done(tx)
}

export async function removeUnplacedImage(id: string, sizes: readonly string[]) {
  const db = await open()
  const tx = db.transaction(['assets', 'meta'], 'readwrite')
  for (const size of sizes) tx.objectStore('assets').delete(`${id}/${size}`)
  tx.objectStore('meta').delete(`upload:${id}`)
  await done(tx)
}

export const put = (store: StoreName, key: string, value: unknown) => putMany(store, [[key, value]])
export const del = (store: StoreName, key: string) => putMany(store, [[key, undefined]])

/** Keep queued rows and recovery records together with their objects and image
 * bytes. Check and clear in one transaction so a concurrent save is retained. */
export async function clearSyncedAccount(owner: string) {
  const db = await open()
  const tx = db.transaction(['objects', 'outbox', 'assets', 'meta'], 'readwrite')
  const completed = done(tx)
  const outbox = tx.objectStore('outbox').count()
  const metadata = tx.objectStore('meta').getAllKeys()
  metadata.onsuccess = () => {
    if (outbox.result || metadata.result.some(key => /^(upload|recovery):/.test(String(key)))) return
    for (const name of ['objects', 'outbox', 'assets', 'meta']) tx.objectStore(name).clear()
    if (databaseName === DB_NAME) tx.objectStore('meta').put(owner, 'cacheOwner')
  }
  await completed
}

export async function clearAll(): Promise<void> {
  const db = await open()
  const names: StoreName[] = ['objects', 'outbox', 'assets', 'meta']
  const tx = db.transaction(names, 'readwrite')
  for (const n of names) tx.objectStore(n).clear()
  return done(tx)
}
