import { createSignal } from 'solid-js'
import { areaFrame, areaMembers, isArea, isAreaItem, itemWorldPosition, type AreaItem, type Sticker, COLUMN_HEADER, columnMembers, isKnownCardType, usableSticker, stickerBounds, type Card, type Id, type Rect } from '@doggynote/core'
import { columnCollapsed, hiddenByColumn } from '../state/columns.ts'
import * as doc from '../state/doc.ts'

// Measured card geometry. Cards report their rendered height through one shared
// ResizeObserver; connectors and culling read it from here. Heights also sync
// (debounced, not undoable) so other devices can cull before measuring.

const els = new Map<Id, HTMLElement>()
const elIds = new WeakMap<Element, Id>()
const measured = new Map<Id, number>()
const measuredWidths = new Map<Id, number>()
export const [layoutTick, setLayoutTick] = createSignal(0)
let layoutQueued = false
export function invalidateMountedLayout() {
  if (layoutQueued) return
  layoutQueued = true
  queueMicrotask(() => { layoutQueued = false; setLayoutTick((n) => n + 1) })
}

let pendingHeights: Record<Id, { h: number }> = {}
let heightTimer: ReturnType<typeof setTimeout> | null = null
let measuring = true

/** Off while zoomed out: low-detail boxes must not overwrite real heights. */
export const setMeasuring = (on: boolean) => (measuring = on)

const ro = new ResizeObserver((entries) => {
  if (!measuring) return
  let changed = false
  for (const e of entries) {
    const id = elIds.get(e.target)
    if (!id) continue
    const el = e.target as HTMLElement
    const card = doc.getCard(id)
    // A collapsed header must never replace the retained expanded height.
    if (card && (card.type === 'area' || columnCollapsed(card))) { delete pendingHeights[id]; continue }
    const h = el.offsetHeight
    // Hidden/detached cards have no rendered height. Keep their last geometry
    // until visible again rather than syncing a zero size.
    if (h === 0) continue
    const w = el.offsetWidth
    if (measured.get(id) !== h || measuredWidths.get(id) !== w) {
      measuredWidths.set(id, w)
      measured.set(id, h)
      changed = true
    }
    if (card && isKnownCardType(card.type) && Math.abs((card.h ?? 0) - h) > 1) {
      pendingHeights[id] = { h }
      heightTimer ??= setTimeout(flushHeights, 400)
    }
  }
  if (changed) setLayoutTick((n) => n + 1)
})

function flushHeights() {
  heightTimer = null
  const p = pendingHeights
  pendingHeights = {}
  for (const id of Object.keys(p)) if (doc.getCard(id)?.type === 'area' || columnCollapsed(doc.getCard(id))) delete p[id]
  doc.silent(p)
}

export function registerCardEl(id: Id, el: HTMLElement) {
  els.set(id, el)
  elIds.set(el, id)
  ro.observe(el)
  // A remounted child may have exactly its old height. Still replace the
  // fallback stacked geometry with its actual DOM offsets for connectors.
  invalidateMountedLayout()
  return () => {
    ro.unobserve(el)
    if (els.get(id) === el) els.delete(id)
    invalidateMountedLayout()
  }
}

export const cardEl = (id: Id) => els.get(id)

/** Re-read one card after a paused animation, as if the observer had fired. */
export function remeasure(el: HTMLElement | null | undefined) {
  if (!el) return
  ro.unobserve(el)
  ro.observe(el)
}

export function cardHeight(c: Card): number {
  // On expansion a cached header measurement is never used.
  if (c.type === 'area') return areaRect(c).h
  if (columnCollapsed(c)) return COLUMN_HEADER
  return measured.get(c.id) ?? c.h
}

export const worldPosition = (item: AreaItem) => itemWorldPosition(item, doc.get)

/** Insertion slot in the visible column order for a drop at this world coordinate. */
export function columnInsertIndex(kids: Card[], y: number): number {
  const index = kids.findIndex(k => {
    const rect = rectOf(k.id)
    return rect && y < rect.y + rect.h / 2
  })
  return index < 0 ? kids.length : index
}
export const worldSticker = (sticker: Sticker): Sticker => ({ ...sticker, ...worldPosition(sticker) })
const [frozenAreas, setFrozenAreas] = createSignal<ReadonlyMap<Id, Rect>>(new Map())
export function freezeArea(id: Id) {
  const area = doc.getCard(id)
  if (isArea(area)) setFrozenAreas(old => new Map(old).set(id, areaRect(area)))
}
export const thawAreas = () => setFrozenAreas(new Map())

export function areaRect(area: Card): Rect {
  const frozen = frozenAreas().get(area.id)
  if (frozen) return frozen
  const members = areaMembers(area, [...doc.cardsOn(area.boardId), ...doc.stickersOn(area.boardId)])
  const bounds = members.flatMap(item => {
    if (item.kind === 'sticker') return [stickerBounds(worldSticker(item))]
    return [{ ...worldPosition(item), w: item.w, h: cardHeight(item) }]
  })
  return areaFrame(area, bounds, columnCollapsed(area))
}

/** World rect, shared by DOM layout, overview, connectors, exports and hit testing. */
export function rectOf(id: Id): Rect | null {
  const o = doc.get(id)
  if (!isAreaItem(o) || o.deletedAt || o.purged || hiddenByColumn(id)) return null
  if (usableSticker(o)) return stickerBounds(worldSticker(o))
  const c = doc.getCard(id)
  if (!c) return null
  if (isArea(c)) return areaRect(c)
  if (c.columnId) {
    const col = doc.getCard(c.columnId)
    if (!col || col.deletedAt || col.purged || columnCollapsed(col)) return null
    const pos = worldPosition(col)
    const colRect = { ...pos, w: col.w, h: cardHeight(col) }
    const el = els.get(id), colEl = els.get(col.id)
    if (!el || !colEl) return stackedChildRect(col, id) ?? colRect
    let x = 0, y = 0
    let n: HTMLElement | null = el
    while (n && n !== colEl) { x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent as HTMLElement | null }
    return { x: pos.x + x, y: pos.y + y, w: el.offsetWidth, h: el.offsetHeight }
  }
  return { ...worldPosition(c), w: c.w, h: cardHeight(c) }
}

// Keep the card edge for row links so the line stays outside the task text.
// Native offsets remain in world units while the canvas pans and zooms.
export function endpointRect(cardId: Id, itemId?: Id | null): Rect | null {
  const box = rectOf(cardId)
  if (!box || !itemId || typeof itemId !== 'string') return box
  const el = cardEl(cardId)
  const row = el?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(itemId)}"]`)
  if (!el || !row || !row.offsetHeight) return box
  let top = 0
  let node: HTMLElement | null = row
  while (node && node !== el) { top += node.offsetTop; node = node.offsetParent as HTMLElement | null }
  return node === el ? { ...box, y: box.y + top, h: row.offsetHeight } : box
}

/** Column layout as drawn zoomed out: a header strip, then children stacked with an 8px inset and gap. */
export { COLUMN_HEADER }
export const COLUMN_INSET = 8

export function stackedChildRect(col: Card, id: Id): Rect | null {
  if (columnCollapsed(col)) return null
  const kids = columnMembers(col, doc.cardsOn(col.boardId))
  const pos = worldPosition(col)
  let y = pos.y + COLUMN_HEADER + COLUMN_INSET - 1
  for (const k of kids) {
    if (hiddenByColumn(k.id)) continue
    const h = cardHeight(k)
    if (k.id === id) return { x: pos.x + COLUMN_INSET + 1, y, w: col.w - (COLUMN_INSET + 1) * 2, h }
    y += h + COLUMN_INSET
  }
  return null
}
