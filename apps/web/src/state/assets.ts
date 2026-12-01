import { newId, type Id } from '@doggynote/core'
import * as idb from './idb.ts'
import { assetUrl } from './api.ts'

import { SIZES, processImage, type AssetSize } from '@doggynote/browser-images'
export { SIZES, type AssetSize }

const listeners = new Set<() => void>()
export const onAssetQueued = (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn))
export type ImportedImage = { assetId: Id; width: number; height: number; sizes: AssetSize[] }

let activeBatches = 0
export const importingImages = () => activeBatches > 0
export function beginImageBatch() {
  activeBatches++
  return () => { activeBatches-- }
}

export async function importImage(file: Blob, checkDestination?: () => void): Promise<ImportedImage> {
  const { width, height, renditions } = await processImage(file)
  const assetId = newId()
  const entries: [string, StoredBlob][] = []
  for (const { size, blob } of renditions) entries.push([`${assetId}/${size}`, await toStored(blob)])
  checkDestination?.()
  const sizes = renditions.map(r => r.size)
  await idb.putImage(assetId, entries)
  try { checkDestination?.() }
  catch (error) {
    await idb.removeUnplacedImage(assetId, sizes)
    throw error
  }
  for (const l of listeners) l()
  return { assetId, width, height, sizes }
}

/** Compare a preview of the pixels rather than encoded bytes. Browsers can
 * choose different encoders for the same image. */
async function pixels(blob: Blob) {
  const bitmap = await createImageBitmap(blob)
  try {
    const width = Math.min(128, bitmap.width), height = Math.min(128, bitmap.height)
    const ctx = new OffscreenCanvas(width, height).getContext('2d')!
    ctx.drawImage(bitmap, 0, 0, width, height)
    return ctx.getImageData(0, 0, width, height).data
  } finally { bitmap.close() }
}

async function sameImage(stored: Blob, chosen: Blob) {
  const [a, b] = await Promise.all([pixels(stored), pixels(chosen)])
  if (a.length !== b.length) return false
  let totalError = 0, differing = 0
  for (let i = 0; i < a.length; i++) {
    const error = Math.abs(a[i]! - b[i]!)
    totalError += error
    if (error > 12) differing++
  }
  return totalError <= a.length * 3 && differing <= a.length * 0.01
}

/** Repair a legacy partial cache in place so references to this image keep
 * their original ID. Preserve every rendition that was already present. */
export async function repairImage(id: Id, file: Blob, dimensions?: { width: number; height: number }) {
  const image = await processImage(file)
  if (dimensions && (dimensions.width !== image.width || dimensions.height !== image.height)) {
    throw new Error('The dimensions differ from the saved card. Choose its original image.')
  }
  const keys = new Set(await idb.keys('assets', `${id}/`))
  const reference = image.renditions.find(({ size }) => keys.has(`${id}/${size}`))
  if (reference) {
    const stored = await localBlob(id, reference.size)
    if (stored && !await sameImage(stored, reference.blob)) {
      throw new Error('That image differs from the saved preview. Choose the original image.')
    }
  }
  const entries: [string, StoredBlob][] = []
  for (const { size, blob } of image.renditions) {
    const key = `${id}/${size}`
    if (!keys.has(key)) entries.push([key, await toStored(blob)])
  }
  if (!entries.length) return
  await idb.putImage(id, entries)
  for (const listener of listeners) listener()
}

export async function pendingUploads(): Promise<Id[]> {
  return (await idb.keys('meta', 'upload:')).map(key => key.slice('upload:'.length))
}

// Stored as bytes + type, not Blob: WebKit can't put Blobs in IndexedDB in
// private/ephemeral sessions.
type StoredBlob = { type: string; data: ArrayBuffer }
const toStored = async (b: Blob): Promise<StoredBlob> => ({ type: b.type, data: await b.arrayBuffer() })

export async function localBlob(assetId: Id, size: AssetSize): Promise<Blob | undefined> {
  const s = await idb.get<StoredBlob>('assets', `${assetId}/${size}`)
  return s ? new Blob([s.data], { type: s.type }) : undefined
}
export const markUploaded = (assetId: Id) => idb.del('meta', `upload:${assetId}`)

/** The largest stored rendition as a PNG, the one image type every clipboard takes. GIFs come out still. */
export async function pngOf(assetId: Id, sizes?: readonly AssetSize[]): Promise<Blob> {
  const size = (['full', 'medium', 'small', 'thumb'] as const).find((s) => !sizes || sizes.includes(s)) ?? 'full'
  let blob = await localBlob(assetId, size).catch(() => undefined)
  if (!blob) {
    const res = await fetch(await assetUrl(assetId, size), { credentials: 'same-origin' })
    if (!res.ok) throw new Error('Image unavailable')
    blob = await res.blob()
  }
  if (blob.type === 'image/png') return blob
  const bitmap = await createImageBitmap(blob)
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
  bitmap.close()
  return canvas.convertToBlob({ type: 'image/png' })
}

// Object URLs for local blobs, ref-counted so unmounted cards release memory.
const urls = new Map<string, { url: string; refs: number }>()

/** Resolve an image URL: the local blob if we have one, else the server. Call `release` on unmount. */
export async function acquireUrl(assetId: Id, size: AssetSize): Promise<string> {
  const key = `${assetId}/${size}`
  const hit = urls.get(key)
  if (hit) {
    hit.refs++
    return hit.url
  }
  let blob: Blob | undefined
  try {
    blob = await localBlob(assetId, size)
  } catch {
    blob = undefined
  }
  if (!blob) return assetUrl(assetId, size)
  const again = urls.get(key)
  if (again) {
    again.refs++
    return again.url
  }
  const url = URL.createObjectURL(blob)
  urls.set(key, { url, refs: 1 })
  return url
}

export function releaseUrl(url: string) {
  for (const [key, v] of urls) {
    if (v.url !== url) continue
    if (--v.refs <= 0) {
      URL.revokeObjectURL(v.url)
      urls.delete(key)
    }
    return
  }
}
