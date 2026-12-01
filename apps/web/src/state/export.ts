import { createSignal } from 'solid-js'
import { areaFamily, isArea, union, type Id, type Rect } from '@doggynote/core'
import { boardDisplayTitle } from '@doggynote/theme'
import * as doc from './doc.ts'
import { API_BASE, apiRaw, hasBearer } from './api.ts'
import { isTauri } from './platform.ts'
import { boardId, clearSelection, endEdit, select, selection } from './ui.ts'
import { rectOf } from '../canvas/layout.ts'
import { hiddenByColumn, connectionEndpoint } from './columns.ts'

// Export the board (or the selection) as a PNG. While `exporting` is on, the
// canvas mounts every card at full detail (no culling, no overview mode); the
// world is then rasterised with modern-screenshot (DOM → SVG → canvas), which
// is loaded only now.

export const [exporting, setExporting] = createSignal(false)
/** Output pixels per world pixel, so image cards load a sharp enough size. */
export const [exportScale, setExportScale] = createSignal(1)

export type ExportOptions = { scope: 'board' | 'selection'; scale: 1 | 2; background: 'theme' | 'transparent' }

const PAD = 32
/** Safari can't make a canvas over ~16.7 megapixels; stay under it everywhere. */
const MAX_PIXELS = 16_000_000

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(null)))

function scopeIds(scope: ExportOptions['scope']): Id[] {
  const visible = [...doc.cardsOn(boardId()), ...doc.stickersOn(boardId())].filter(o => !hiddenByColumn(o.id))
  if (scope === 'board') return visible.filter(o => o.kind !== 'card' || !o.columnId).map(o => o.id)
  const sel = selection()
  const include = new Set(sel)
  for (const item of visible) if (sel.has(item.id) && isArea(item)) for (const member of areaFamily(item, visible)) include.add(member.id)
  return visible.filter(o => include.has(o.id)).map(o => o.id)
}

/** Waits (up to ~5 s) until every image shows its final size. */
async function imagesReady(world: HTMLElement) {
  for (let i = 0; i < 100; i++) {
    const imgs = [...world.querySelectorAll('img')]
    const ready = (img: HTMLImageElement) =>
      !!img.getAttribute('src') && img.complete && img.naturalWidth > 0 && (img.dataset.testid !== 'card-image' || img.dataset.loaded === img.dataset.size)
    // A sticker's blank stays until its art has finished fading in.
    if (imgs.every(ready) && !world.querySelector('.sticker-blank')) return
    await new Promise((r) => setTimeout(r, 50))
  }
}

/** Link-preview images from other sites go through our proxy, so their pixels can be read. */
async function viaProxy(url: string): Promise<string | false> {
  if (!/^https?:/.test(url)) return false
  const own = new URL(API_BASE || location.origin)
  if (new URL(url).origin === own.origin) return false
  try {
    const blob = await (await apiRaw(`/api/proxy-image?url=${encodeURIComponent(url)}`)).blob()
    return await new Promise<string>((resolve, reject) => {
      const r = new FileReader()
      r.onload = () => resolve(r.result as string)
      r.onerror = () => reject(r.error)
      r.readAsDataURL(blob)
    })
  } catch {
    return false
  }
}

export type Rendered = { blob: Blob; width: number; height: number; scale: number }

export async function renderPng(opts: ExportOptions): Promise<Rendered> {
  const ids = scopeIds(opts.scope)
  if (!ids.length) throw new Error(opts.scope === 'selection' ? 'Select some cards first.' : 'This board is empty.')
  const keep = new Set(ids)
  const prevSelection = [...selection()]
  endEdit()
  clearSelection()
  setExportScale(opts.scale)
  setExporting(true)
  try {
    await nextFrame()
    await nextFrame()
    const world = document.querySelector<HTMLElement>('[data-testid="world"]')
    if (!world) throw new Error('Nothing to export')
    await imagesReady(world)

    const bounds = new Map<Id, Rect>()
    const partialColumns = new Set<Id>()
    for (const id of ids) {
      const rect = rectOf(id)
      if (!rect) continue
      bounds.set(id, rect)
      const column = doc.getCard(id)?.columnId
      if (column && !keep.has(column)) partialColumns.add(column)
    }
    const b = union([...bounds.values()])
    if (!b) throw new Error('There are no visible items to export.')
    const box = { x: Math.floor(b.x - PAD), y: Math.floor(b.y - PAD), w: Math.ceil(b.w + PAD * 2), h: Math.ceil(b.h + PAD * 2) }
    const scale = Math.min(opts.scale, Math.sqrt(MAX_PIXELS / (box.w * box.h)))
    if (scale < 0.25) throw new Error('This is too big to export as one picture. Try exporting a selection.')

    const root = getComputedStyle(document.documentElement)
    const keepNode = (n: Node) => {
      if (!(n instanceof Element)) return true
      if (n.matches('.connect-handle, .resize-handle, .comment-badge, .column-toggle, .position-lock-badge, .grid-glow, .area-actions, .area-grip, .area-empty-hint, .area-edge, .sticker-selection-layer, .sticker-selection, .sticker-accessible-pick, .convention-actions')) return false
      const sticker = n.getAttribute('data-sticker-id')
      if (sticker && !keep.has(sticker)) return false
      const card = n.getAttribute('data-card-id')
      if (card && !keep.has(card) && !partialColumns.has(card)) {
        const column = doc.getCard(card)?.columnId
        if (!column || !keep.has(column)) return false
      }
      const conn = n.getAttribute('data-connection-id') ?? n.getAttribute('data-connection-end-id')
      if (conn) {
        const c = doc.get(conn)
        if (!c || c.kind !== 'connection') return false
        // A member hidden in a collapsed column is drawn at its column.
        const inScope = (id: Id) => { const endpoint = connectionEndpoint(id); return !!endpoint && (keep.has(endpoint) || keep.has(doc.getCard(endpoint)?.columnId ?? '')) }
        if (!inScope(c.from) || !inScope(c.to)) return false
      }
      return true
    }

    const { domToCanvas } = await import('modern-screenshot')
    const shot = await domToCanvas(world, {
      width: box.w,
      height: box.h,
      scale,
      style: { transform: `translate(${-box.x}px, ${-box.y}px)`, width: `${box.w}px`, height: `${box.h}px` },
      filter: keepNode,
      // The connector layer is a 1×1 SVG that overflows onto the board; a
      // clone gets clipped to that box, so size it to the export area.
      onCloneNode: (clone) => {
        // A selected member needs its column while styles are copied. Lift the
        // finished clone into world coordinates before the image is rendered.
        for (const shell of (clone as Element).querySelectorAll<HTMLElement>('.card-column')) {
          if (!partialColumns.has(shell.dataset.cardId!)) continue
          for (const member of shell.querySelectorAll<HTMLElement>('.card.in-column')) {
            const rect = bounds.get(member.dataset.cardId!)
            if (!rect) continue
            // The computed clone contains logical inset properties too.
            member.style.setProperty('inset', `${rect.y}px auto auto ${rect.x}px`, 'important')
            Object.assign(member.style, { position: 'absolute', zIndex: shell.style.zIndex, width: `${rect.w}px`, height: `${rect.h}px`, margin: '0' })
            shell.before(member)
          }
          shell.remove()
        }
        for (const svg of (clone as Element).querySelectorAll?.('svg.connections') ?? []) {
          svg.setAttribute('width', String(box.w))
          svg.setAttribute('height', String(box.h))
          svg.setAttribute('viewBox', `${box.x} ${box.y} ${box.w} ${box.h}`)
          // Both connector layers must fill the exported world rectangle.
          svg.setAttribute('style', `position:absolute;left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px;overflow:visible`)
        }
      },
      fetchFn: viaProxy,
      // Same-origin session cookie (browser) or ?t= tokens already in the URLs (desktop).
      fetch: { requestInit: { credentials: hasBearer() ? 'omit' : 'same-origin', cache: 'force-cache' } },
    })
    // The background goes under the picture here rather than on the cloned world,
    // which is shifted, so it would leave the padding bare in WebKit.
    const out = document.createElement('canvas')
    out.width = shot.width
    out.height = shot.height
    const ctx = out.getContext('2d')!
    if (opts.background === 'theme') {
      ctx.fillStyle = root.getPropertyValue('--dn-bg').trim()
      ctx.fillRect(0, 0, out.width, out.height)
    }
    ctx.drawImage(shot, 0, 0)
    const blob = await new Promise<Blob | null>((r) => out.toBlob(r, 'image/png'))
    if (!blob) throw new Error('Export failed')
    return { blob, width: out.width, height: out.height, scale }
  } finally {
    setExporting(false)
    if (prevSelection.length) select(prevSelection)
  }
}

const fileName = () => `${boardDisplayTitle(doc.getBoard(boardId()), 'board').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'board'}.png`

/** Renders and saves: the native Save dialog in the Mac app, a download in the browser. */
export async function exportPng(opts: ExportOptions): Promise<Rendered> {
  const out = await renderPng(opts)
  if (isTauri) {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('save_png', new Uint8Array(await out.blob.arrayBuffer()), { headers: { 'x-name': fileName() } })
  } else {
    const url = URL.createObjectURL(out.blob)
    const a = document.createElement('a')
    a.href = url
    a.download = fileName()
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }
  return out
}
