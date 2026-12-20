import { areaAt, areaPlacement, rootAreaId, setAreaDropTarget } from '../state/areas.ts'
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack } from 'solid-js'
import { isPositionLocked } from '../state/position.ts'
import { StickerLayer, groupTurn, selectionRing, setGroupTurn, setManipulatingSticker, stickerAt, stickerRingAt } from './StickerLayer.tsx'
import { armedSticker, cancelStickerPlacement, placeSticker, setStickerGhost } from '../state/stickers.ts'
import { ringGesture, transformSticker, transformStickerGroup, stickerBounds, usableSticker, newId, type Sticker } from '@doggynote/core'
import { exporting } from '../state/export.ts'
import {
  GRID,
  AREA_HEADER, isArea,
  LOD_ZOOM,
  dotSpacing,
  edgeNear,
  snap,
  clampZoom,
  cullRect,
  editCamera,
  fitCamera,
  intersects,
  isDoubleTap,
  momentumStep,
  nearestSide,
  pinchCamera,
  readableCamera,
  ordersBetween,
  panBy,
  rectFromPoints,
  screenToWorld,
  worldToScreen,
  union,
  viewRect,
  zoomAt,
  type Camera,
  type Card,
  type Id,
  type Obj,
  type Rect,
  type Side,
  type Tap,
  type Vec,
} from '@doggynote/core'
import { COPY } from '@doggynote/theme'
import { enterBoard } from '../state/keyboardNav.ts'
import { CollaborationOverlay } from '../ui/Collaboration.tsx'
import { peers, liveState, clearLivePreviews } from '../state/realtime.ts'
import * as doc from '../state/doc.ts'
import {
  beginEdit,
  boardId,
  camera,
  clearSelection,
  connectMode,
  editingId,
  endEdit,
  loadCamera,
  openBoard,
  saveCamera,
  select,
  selectMore,
  selection,
  setCamera,
  setConnectMode,
  setNearHandle,
  setSelection,
  setTrashOpen,
  setViewport,
  trashOpen,
  viewport,
} from '../state/ui.ts'
import { columnCollapsed, connectionEndpoint, hiddenByColumn } from '../state/columns.ts'
import { columnChildren, connect, createCard } from '../state/actions.ts'
import { CardView } from './CardView.tsx'
import { LodLayer } from './LodLayer.tsx'
import { Connections, createConnectionGeometry } from './Connections.tsx'
import { cardEl, rectOf, columnInsertIndex, worldPosition, worldSticker, freezeArea, thawAreas, setMeasuring } from './layout.ts'
import { setDropTarget, dropTarget, connectPreview, setConnectPreview, draggingIds, setDraggingIds, resizingId, setResizingId } from './dnd.ts'
import { isExtensionCard } from '../state/extensionFrames.ts'
import { snapTick, snapToGrid } from '../state/grid.ts'
import { handleCanvasDrop, handleCanvasPaste } from './paste.ts'
import { isClipProxy } from '../state/clipboard.ts'
import { BoardIconSvg } from '../ui/icons.tsx'
import { setToyboxOpen, toyboxOpen } from '../ui/ToyboxPanel.tsx'
import { setThreadCardId, threadCardId } from '../state/comments.ts'
import { haptic, phone, touch } from '../state/device.ts'
import { resetPageScroll, visible as visibleArea } from '../state/viewport.ts'
import { showToast } from '../state/toast.ts'
import { boardDrawing } from '../state/drawing.ts'
import { BoardInkBar, BoardInkPreview, createBoardInk } from '../drawing/BoardInk.tsx'
import { MoveBoardPickerHost } from '../ui/MoveBoardPicker.tsx'
import { moveDestinationProblem, moveFamily, moveItemsToBoard } from '../state/boardMoves.ts'
import { cancelBoardMoveMotion, prepareBoardMoveMotion } from './boardMoveMotion.ts'
import { boardDropTarget, setBoardDropTarget } from './dnd.ts'
import { CardContextMenu, type ContextPoint } from '../ui/CardContextMenu.tsx'

type Gesture =
  | { kind: 'sticker'; original: Sticker; action: 'move' | 'transform'; start: Vec; client: Vec; canDrag: boolean; moved: boolean; snap: Record<Id, Partial<Obj>> }
  | { kind: 'sticker-place'; start: Vec; moved: boolean }
  | { kind: 'sticker-group'; originals: Sticker[]; pivot: Vec; start: Vec; client: Vec; turn: number; moved: boolean; snap: Record<Id, Partial<Obj>> }
  | { kind: 'pan'; last: Vec; start: Vec; target: HTMLElement; samples?: Tap[] }
  | { kind: 'marquee'; start: Vec; base: Set<Id> }
  | { kind: 'press'; id: Id; start: Vec; shift: boolean; target: HTMLElement; client: Vec }
  | { kind: 'drag'; ids: Id[]; primary: Id; startWorld: Vec; origins: Map<Id, Vec>; snap: Record<Id, Partial<Obj>>; lastGrid?: string }
  | { kind: 'resize'; id: Id; startX: number; w0: number; h0?: number; startY?: number; snap: Record<Id, Partial<Obj>>; lastGrid?: number }
  | { kind: 'connect'; from: Id; fromSide: Side; fromItemId?: Id }
  // Touch: a finger is down but hasn't decided yet (tap, pan, drag or long-press).
  | { kind: 'tpress'; id: Id | null; start: Vec; last: Vec; target: HTMLElement; pointerId: number; nodrag: boolean; timer: ReturnType<typeof setTimeout> }
  | { kind: 'pinch'; ids: [number, number]; startCam: Camera; a0: Vec; b0: Vec }
  // Touch: double-tap, hold, then slide up to zoom in or down to zoom out.
  | { kind: 'tzoom'; anchor: Vec; startY: number; startCam: Camera }

const DRAG_THRESHOLD = 4
/** Fingers wobble: a touch has to travel further before it counts as a drag. */
const TOUCH_SLOP = 10
const LONG_PRESS_MS = 350
/** Double-tap-and-slide zoom: the zoom doubles every ~90 screen px. */
const TAP_ZOOM_RATE = 0.008
/** Screen px around a checkbox that still toggles it on touch. */
const CHECK_REACH = 24
/** Smallest zoom a phone opens a board at: below this, notes stop being readable. */
const PHONE_MIN_ZOOM = 0.8
/** Height of the formatting dock that sits on the keyboard while editing a note (EditDock). */
const EDIT_DOCK = 56

type Client = { clientX: number; clientY: number; altKey?: boolean }

export function Canvas(props: { readOnly: boolean }) {
  const connectionGeometry = createConnectionGeometry()
  const [contextPoint, setContextPoint] = createSignal<ContextPoint | null>(null)
  let vp!: HTMLDivElement
  const [marquee, setMarquee] = createSignal<Rect | null>(null)
  const [spaceHeld, setSpaceHeld] = createSignal(false)
  const [panning, setPanning] = createSignal(false)
  let gesture: Gesture | null = null
  let lastPress: { id: Id; board: Id; at: number } | null = null

  // An export needs every card in full, whatever the zoom.
  const lod = createMemo(() => camera().zoom < LOD_ZOOM && !exporting())
  const [snapping, setSnapping] = createSignal(false)

  // Background dots: two CSS variables per camera change, no DOM.
  const dots = () => {
    const c = camera()
    const step = dotSpacing(c.zoom)
    const ox = (-c.x * c.zoom) % step
    const oy = (-c.y * c.zoom) % step
    return {
      '--dot-step': `${step}px`,
      '--dot-x': `${ox - step / 2}px`,
      '--dot-y': `${oy - step / 2}px`,
      // Fade out as the overview takes over.
      '--dot-alpha': String(Math.min(1, Math.max(0, (c.zoom - 0.12) / 0.2))),
    }
  }

  // Promote the world to its own GPU layer only while the camera moves. A
  // permanent will-change pins the raster at the zoom it was created at, so a
  // zoomed-out board would composite a texture many times too large.
  const [moving, setMoving] = createSignal(false)
  let movingTimer: ReturnType<typeof setTimeout> | undefined
  createEffect(
    on(
      camera,
      () => {
        setMoving(true)
        clearTimeout(movingTimer)
        movingTimer = setTimeout(() => setMoving(false), 160)
      },
      { defer: true },
    ),
  )
  createEffect(() => setMeasuring(!lod()))

  // Cards hidden in a collapsed column can't stay selected, edited or mid-gesture.
  createEffect(() => {
    const hidden = [...selection()].filter(hiddenByColumn)
    if (hidden.length) {
      const parents = hidden.map(id => rootAreaId(id) && columnCollapsed(doc.getCard(rootAreaId(id))) ? rootAreaId(id)! : doc.getCard(id)?.columnId).filter((id): id is string => !!id)
      select(new Set([...selection()].filter((id) => !hidden.includes(id)).concat(parents)))
      // Undoing a search reveal (or a remote collapse) must not strand the
      // selection below the now-hidden stack. Keep its header in context.
      if (selection().size === 1) {
        const parent = parents[0], board = boardId()
        requestAnimationFrame(() => {
          if (boardId() !== board || !selection().has(parent) || !columnCollapsed(doc.getCard(parent))) return
          const r = rectOf(parent), v = viewport(), cam = camera()
          if (!r) return
          const focus = () => requestAnimationFrame(() => cardEl(parent)?.querySelector<HTMLButtonElement>('.column-toggle')?.focus({ preventScroll: true }))
          if (!intersects(r, viewRect(cam, v.width, v.height))) {
            animateCamera({ x: r.x + r.w / 2 - v.width / cam.zoom / 2, y: r.y + r.h / 2 - v.height / cam.zoom / 2, zoom: cam.zoom }, 180, focus)
          } else focus()
        })
      }
    }
    const hiddenConnections = [...selection()].filter((id) => {
      const conn = doc.get(id)
      return conn?.kind === 'connection' && connectionEndpoint(conn.from) === connectionEndpoint(conn.to)
    })
    if (hiddenConnections.length) select([...selection()].filter((id) => !hiddenConnections.includes(id)))
    const editing = editingId()
    if (editing && hiddenByColumn(editing)) endEdit()
    const connecting = connectMode()?.from
    if (connecting && hiddenByColumn(connecting)) setConnectMode(null)
    const target = dropTarget()
    if (target && columnCollapsed(doc.getCard(target.columnId))) setDropTarget(null)
    const g = gesture
    if (g && (('id' in g && g.id && hiddenByColumn(g.id)) || (g.kind === 'connect' && hiddenByColumn(g.from)))) cancelGesture()
  })

  // ---- culling ---------------------------------------------------------------
  const cull = createMemo(
    () => {
      const c = camera()
      const v = viewport()
      // Margin + coarse snapping: panning re-culls only every few hundred
      // screen pixels, so cards aren't mounted/unmounted every frame. Kept
      // modest: every mounted card costs DOM and decoded-image memory.
      const step = 2 ** Math.round(Math.log2(256 / c.zoom))
      return cullRect(viewRect(c, v.width, v.height), 160 / c.zoom, step)
    },
    undefined,
    { equals: (a, b) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h },
  )

  const visible = createMemo(() => {
    if (exporting()) return doc.cardsOn(boardId()).filter(c => !c.columnId && !hiddenByColumn(c.id))
    const r = cull()
    const active = doc.getCard(editingId())
    const editingRoot = active?.columnId ?? active?.id
    return doc.cardsOn(boardId()).filter(c => { const box = !c.columnId && rectOf(c.id); return !!box && (c.id === editingRoot || intersects(r, box)) })
  })

  const measure = () => {
    const r = vp.getBoundingClientRect()
    setViewport({ width: r.width, height: r.height, left: r.left, top: r.top })
  }

  // ---- camera per board ------------------------------------------------------
  createEffect(
    on(boardId, (id) => {
      cancelCameraAnimation()
      stopMomentum()
      // Effects can run before the ResizeObserver's first callback. Measure even when a
      // saved camera is restored: a ⌘1 or ⌘0 that lands first would otherwise fit the
      // board into the 1×1 placeholder viewport and zoom out to the minimum.
      measure()
      const saved = loadCamera(id)
      if (saved) return setCamera(saved)
      const v = viewport()
      const rects = doc.cardsOn(id).filter(c => !c.columnId).flatMap(c => { const r = rectOf(c.id); return r ? [r] : [] })
      rects.push(...doc.stickersOn(id).filter(s => !hiddenByColumn(s.id)).map(s => stickerBounds(worldSticker(s))))
      const b = union(rects)
      if (!b) return setCamera({ x: -v.width / 2, y: -v.height / 3, zoom: 1 })
      // A phone screen would shrink a whole board to dots: start readable, at its top-left.
      setCamera(phone() ? readableCamera(b, v.width, v.height, PHONE_MIN_ZOOM) : fitCamera(b, v.width, v.height))
    }),
  )
  createEffect(
    on(boardId, () => {
      cancelBoardMoveMotion(); resetInteraction(); cancelStickerPlacement()
      // A thread belongs to a card on the board you left.
      setThreadCardId(null)
    }, { defer: true }),
  )

  // ---- editing on touch --------------------------------------------------------
  // Editing on a phone glides the card to a readable size near the top, keeps
  // the caret above the keyboard, and glides back afterwards.
  let editReturn: Camera | null = null
  createEffect(
    on(
      editingId,
      (id, prev) => {
        // A colour card has nothing to type into: its panel opens where the card already is.
        if (id && focusEdits() && !panelEdit(id)) {
          if (!prev) editReturn = camera()
          movedWhileEditing = false
          resetPageScroll()
          const r = rectOf(id)
          if (r) animateCamera(editCamera(editRect(id, r), editRoom(), camera()), 260, () => requestAnimationFrame(revealCaret))
        } else if (!id && prev) {
          // Native text handles do not capture their pointer to the canvas.
          // Their editor may disappear before the release reaches us.
          for (const pointerId of editorFingers) fingers.delete(pointerId)
          editorFingers.clear()
          stopKeepingEditFocus()
          if (!fingers.size && !gesture) clearTouchHistory()
          if (editReturn && !movedWhileEditing) animateCamera(editReturn, 260)
          editReturn = null
          resetPageScroll()
        }
      },
      { defer: true },
    ),
  )
  // Only changes when editing starts, stops or moves to another card (not with the keyboard).
  const touchEditing = createMemo(() => (focusEdits() ? editingId() : null))
  createEffect(() => {
    const id = touchEditing()
    if (!id) return
    let selectionFrame = 0
    const onSelection = () => {
      cancelAnimationFrame(selectionFrame)
      // Moving the native selection out from under its handles/menu makes the
      // browser anchor that menu to stale geometry (often the screen's top).
      if (hasEditSelection()) { cancelCameraAnimation(); return }
      selectionFrame = requestAnimationFrame(() => { if (editingId() === id) revealCaret() })
    }
    document.addEventListener('selectionchange', onSelection)
    // The app never scrolls; iOS scrolling the page to a field slides the grid away.
    const onScroll = () => resetPageScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    const done = () => {
      endEdit()
      clearSelection()
    }
    // A colour card has nothing to type into: its panel owns focus and there's no
    // keyboard. Tapping the board finishes it.
    const typed = !panelEdit(id)
    const taskDetailsOpen = () => !!cardEl(id)?.querySelector('.task-details')
    // The keyboard going away means done, however it went (iOS ✓, Android's back
    // gesture, which keeps focus). Only once it was seen to open: a hardware
    // keyboard never opens one, and turning the phone resizes everything.
    let opened = false
    let width = untrack(visibleArea).width
    createEffect(
      on(visibleArea, (v) => {
        if (!typed) return
        if (v.width !== width) {
          width = v.width
          opened = false
          return
        }
        // A pinch-zoomed page shrinks the visual viewport too.
        if (Math.abs((window.visualViewport?.scale ?? 1) - 1) > 0.01) return
        if (v.height < innerHeight * 0.8) opened = true
        else if (opened && v.height >= innerHeight * 0.9 && editingId() === id) {
          opened = false
          // Moving from typing to a checklist's date picker also hides the keyboard.
          if (!taskDetailsOpen()) done()
        }
      }),
    )
    // Focus leaving the card (the keyboard's own ✓ just blurs) means done too. A
    // frame later, so focus moving within the card (a note's buffer handing over
    // to its editor) or to the dock's format buttons doesn't count.
    let blurFrame = 0
    const onFocusOut = () => {
      if (!typed) return
      cancelAnimationFrame(blurFrame)
      blurFrame = requestAnimationFrame(() => {
        // A finger on the board: the tap decides what happens to the edit.
        if (editingId() !== id || fingers.size) return
        const active = document.activeElement
        if (active && active !== document.body && (cardEl(id)?.contains(active) || active.closest('.edit-dock, .selection-bar, .menu, .table-pop'))) return
        if (active === document.body && taskDetailsOpen()) return
        // A table's panel (fill, tags) is open: a tap in it may leave nothing focused, and the edit goes on.
        if (document.querySelector('.table-pop')) return
        done()
      })
    }
    document.addEventListener('focusout', onFocusOut)
    onCleanup(() => {
      cancelAnimationFrame(blurFrame)
      cancelAnimationFrame(selectionFrame)
      document.removeEventListener('selectionchange', onSelection)
      window.removeEventListener('scroll', onScroll)
      document.removeEventListener('focusout', onFocusOut)
    })
  })
  // The keyboard arriving (or leaving) changes the room: glide to the new aim
  // rather than snapping. Once the user has panned, only keep the caret in view.
  createEffect(
    on(
      visibleArea,
      () => {
        const id = editingId()
        if (!id || !focusEdits() || hasEditSelection()) return
        const r = rectOf(id)
        if (movedWhileEditing || !r || panelEdit(id)) return void requestAnimationFrame(revealCaret)
        const aim = editCamera(editRect(id, r), editRoom(), camera())
        aim.y += caretShift(aim) / aim.zoom
        const c = camera()
        if (Math.abs(aim.x - c.x) * c.zoom < 1 && Math.abs(aim.y - c.y) * c.zoom < 1 && Math.abs(aim.zoom - c.zoom) < 0.001) return
        animateCamera(aim, 160, () => requestAnimationFrame(revealCaret))
      },
      { defer: true },
    ),
  )
  // A proposal preview frames its changes; that camera isn't the board's own.
  createEffect(() => { if (!doc.previewing()) saveCamera(boardId(), camera()) })

  // ---- helpers -----------------------------------------------------------------
  const local = (e: { clientX: number; clientY: number }): Vec => {
    const r = vp.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const toWorld = (e: { clientX: number; clientY: number }) => screenToWorld(camera(), local(e))
  // Draw mode: presses on the board become ink (drawing/BoardInk.tsx).
  const ink = createBoardInk(() => props.readOnly, toWorld)

  const domCardAt = (el: Element | null): Id | null => (el?.closest('[data-card-id]') as HTMLElement | null)?.dataset.cardId ?? null

  /** Topmost card under a world point. Zoomed out, cards are pixels on a canvas, so hit-test geometry. */
  function cardAtWorld(p: Vec): Id | null {
    let best: Card | null = null
    for (const c of doc.cardsOn(boardId())) {
      if (c.columnId) continue
      const r = rectOf(c.id)
      if (!r) continue
      if (isArea(c) && p.y > r.y + AREA_HEADER && p.x > r.x + 8 && p.x < r.x + r.w - 8 && p.y < r.y + r.h - 8) continue
      if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h && (!best || (isArea(best) && !isArea(c)) || (isArea(best) === isArea(c) && (c.z ?? 0) > (best.z ?? 0)))) best = c
    }
    if (best?.type === 'column' && !columnCollapsed(best)) {
      // A card inside the column, if the point is on one.
      for (const k of columnChildren(best.id)) {
        const r = rectOf(k.id)
        if (r && p.y >= r.y && p.y <= r.y + r.h) return k.id
      }
    }
    return best?.id ?? null
  }

  const cardIdAt = (el: Element | null, e?: { clientX: number; clientY: number }): Id | null =>
    domCardAt(el) ?? (lod() && e && (el as HTMLElement | null)?.closest?.('.lod-layer') ? cardAtWorld(toWorld(e)) : null)

  function columnAt(p: Vec, exclude: Set<Id>): Card | null {
    for (const c of doc.cardsOn(boardId())) {
      if (c.type !== 'column' || hiddenByColumn(c.id) || columnCollapsed(c) || c.columnId || exclude.has(c.id) || isPositionLocked(c.id)) continue
      const r = rectOf(c.id)
      if (r && p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h + 40) return c
    }
    return null
  }

  let boardHoverFamily: { key: string; exclude: Set<Id>; count: number; destination?: Id; problem?: string | null } | null = null
  /** Geometric hit-testing ignores dragged content even under pointer capture and LOD. */
  function updateBoardDrop(ids: Id[], point: Vec) {
    const key = ids.join(',')
    if (boardHoverFamily?.key !== key) {
      const family = moveFamily(ids)
      boardHoverFamily = { key, exclude: new Set(family.items.map(o => o.id)), count: family.roots.length }
    }
    const cache = boardHoverFamily, exclude = cache.exclude
    let hit: Card | undefined, top = -Infinity
    for (const c of doc.cardsOn(boardId())) {
      if (exclude.has(c.id) || hiddenByColumn(c.id)) continue
      const r = rectOf(c.id)
      if (!r || point.x < r.x || point.x > r.x + r.w || point.y < r.y || point.y > r.y + r.h) continue
      if (isArea(c) && point.y > r.y + AREA_HEADER && point.x > r.x + 8 && point.x < r.x + r.w - 8 && point.y < r.y + r.h - 8) continue
      const z = isArea(c) ? -Infinity : c.columnId ? (doc.getCard(c.columnId)?.z ?? 0) + 0.5 : c.z
      if (z >= top) { hit = c; top = z }
    }
    if (hit?.type !== 'board') { setBoardDropTarget(null); return }
    const destination = (hit.content as { boardId: Id }).boardId
    if (cache.destination !== destination) { cache.destination = destination; cache.problem = moveDestinationProblem(ids, destination) }
    if (cache.problem) { setBoardDropTarget(null); return }
    const old = boardDropTarget()
    if (old?.cardId !== hit.id || old.count !== cache.count) setBoardDropTarget({ cardId: hit.id, boardId: destination, count: cache.count })
  }
  const moveGestureIds = () => [...selection()].filter(id => { const o = doc.get(id); return o?.kind === 'card' || o?.kind === 'sticker' })
  function finishBoardDrop(ids: Id[], snap: Record<Id, Partial<Obj>>): boolean {
    const target = boardDropTarget()
    setBoardDropTarget(null); boardHoverFamily = null
    if (!target) return false
    const r = rectOf(target.cardId), viewportRect = vp.getBoundingClientRect()
    const point = r ? worldToScreen(camera(), { x: r.x + r.w / 2, y: r.y + Math.min(r.h / 2, 42) }) : { x: 0, y: 0 }
    const animate = prepareBoardMoveMotion(moveFamily(ids).roots.map(o => o.id), { x: point.x + viewportRect.left, y: point.y + viewportRect.top })
    // Roll back uncommitted drag geometry first: the move's inverse must be the pre-drag layout.
    for (const [id, patch] of Object.entries(snap)) doc.transient(id, patch)
    thawAreas(); setAreaDropTarget(null); setDropTarget(null); setDraggingIds(new Set<Id>()); setManipulatingSticker(null)
    const result = moveItemsToBoard(ids, target.boardId)
    doc.unmarkBusy(Object.keys(snap)); clearLivePreviews()
    if (result.ok) { animate(); haptic('drop') } else showToast(result.reason)
    return true
  }
  const boardDropStyle = () => {
    const target = boardDropTarget(), r = target && rectOf(target.cardId), cam = camera()
    if (!r) return {}
    const p = worldToScreen(cam, r)
    return { left: `${p.x - 5}px`, top: `${p.y - 5}px`, width: `${r.w * cam.zoom + 10}px`, height: `${r.h * cam.zoom + 10}px` }
  }

  // ---- pointer -------------------------------------------------------------------
  // Mouse and pen: one gesture at a time, as on desktop. Touch has its own path
  // below (pan by default, pinch with two fingers, long-press to lift).
  let lastPointerType = 'mouse'

  function startStickerGesture(e: PointerEvent): boolean {
    if (props.readOnly || e.button !== 0 || spaceHeld() || connectMode()) return false
    if (armedSticker()) {
      startGesture(e, { kind: 'sticker-place', start: { x: e.clientX, y: e.clientY }, moved: false })
      setStickerGhost({ sticker: armedSticker()!, at: { x: e.clientX, y: e.clientY }, touch: e.pointerType === 'touch' })
      return true
    }
    const handle = (e.target as Element).closest<HTMLElement>('[data-sticker-handle]')
    const ring = handle ? selectionRing() ?? undefined : stickerRingAt(toWorld(e), e.pointerType === 'touch')
    if (ring && !ring.single) {
      // One ring around several stickers turns and scales them together about its center.
      const originals = ring.ids.map((id) => worldSticker(JSON.parse(JSON.stringify(doc.get(id))) as Sticker)).filter((s) => doc.canWriteObject(s) && !isPositionLocked(s.id))
      if (!originals.length) return false
      editReturn = null
      endEdit(); for (const s of originals) { const id = rootAreaId(s.id); if (id) freezeArea(id) } doc.markBusy(originals.map((s) => s.id))
      startGesture(e, { kind: 'sticker-group', originals, pivot: ring.center, start: toWorld(e), client: { x: e.clientX, y: e.clientY }, turn: groupTurn(), moved: false, snap: Object.fromEntries(originals.map((s) => [s.id, doc.snapshot(s.id, ['x', 'y', 'w', 'angle', 'areaId'])])) })
      e.preventDefault()
      return true
    }
    const hit = ring?.single ?? stickerAt(toWorld(e), e.pointerType === 'touch')
    if (!hit || !doc.canWriteObject(hit) || isPositionLocked(hit.id)) return false
    // The sticker under the pointer becomes the new point of interest.
    editReturn = null
    endEdit()
    // Shift-click adds or removes a sticker, like a card.
    if (!ring && e.pointerType !== 'touch' && e.shiftKey) { toggle(hit.id); e.preventDefault(); return true }
    // Grabbing one of several selected things moves them all, like cards.
    if (!ring && selection().has(hit.id) && selection().size > 1) {
      startGesture(e, { kind: 'press', id: hit.id, start: { x: e.clientX, y: e.clientY }, shift: false, target: e.target as HTMLElement, client: { x: e.clientX, y: e.clientY } })
      e.preventDefault()
      return true
    }
    const canDrag = e.pointerType !== 'touch' || selection().has(hit.id) || !!ring
    const original = ring?.single ? JSON.parse(JSON.stringify(hit)) as Sticker : worldSticker(JSON.parse(JSON.stringify(hit)) as Sticker)
    doc.markBusy([hit.id])
    startGesture(e, { kind: 'sticker', original, action: ring ? 'transform' : 'move', start: toWorld(e), client: { x: e.clientX, y: e.clientY }, canDrag, moved: false, snap: { [hit.id]: doc.snapshot(hit.id, ['x', 'y', 'w', 'angle', 'z', 'areaId']) } })
    if (e.pointerType !== 'touch' || ring) select([hit.id])
    e.preventDefault()
    return true
  }

  function onPointerDown(e: PointerEvent) {
    cancelBoardMoveMotion(); boardHoverFamily = null
    lastPointerType = e.pointerType
    if (e.pointerType === 'touch') return touchDown(e)
    if (e.button === 2) return
    if (boardDrawing() && e.button === 0 && !spaceHeld() && !(e.target as Element).closest('[data-nodrag]') && ink.down(e)) return capture(e.pointerId)
    if (startStickerGesture(e)) return
    const target = e.target as HTMLElement
    lastPress = null
    const editing = editingId()

    if (target.closest('[data-nodrag]')) return
    if (!target.closest('button, a, input, textarea, select, [contenteditable="true"]') && !insideEditor(e, editing)) {
      vp.focus({ preventScroll: true })
    }
    if (e.button === 1 || spaceHeld() || props.readOnly) {
      e.preventDefault()
      const p = { x: e.clientX, y: e.clientY }
      return startGesture(e, { kind: 'pan', last: p, start: p, target })
    }
    if (insideEditor(e, editing)) return
    if (startHandleGesture(e, target)) return
    const id = cardIdAt(target, e)
    if (id) {
      if (connectTap(id, target, e.clientX)) { e.preventDefault(); return }
      return startGesture(e, { kind: 'press', id, start: { x: e.clientX, y: e.clientY }, shift: e.shiftKey, target, client: { x: e.clientX, y: e.clientY } })
    }
    // Background.
    endEdit()
    setConnectMode(null)
    if (!e.shiftKey) clearSelection()
    const start = toWorld(e)
    startGesture(e, { kind: 'marquee', start, base: new Set(e.shiftKey ? selection() : []) })
  }

  /**
   * Is this press inside the card being edited (not on its handles)? Uses the
   * event path: an editor widget may re-render, detaching the target, before
   * the event reaches us.
   */
  function insideEditor(e: PointerEvent, editing: Id | null): boolean {
    const el = editing ? cardEl(editing) : null
    if (!el) return false
    const path = e.composedPath()
    return path.includes(el) && !path.some((n) => n instanceof HTMLElement && (n.hasAttribute('data-resize') || n.hasAttribute('data-connect-handle')))
  }

  function closePanelSheets(): boolean {
    if (!toyboxOpen() && !trashOpen() && !threadCardId()) return false
    setToyboxOpen(false)
    setTrashOpen(false)
    setThreadCardId(null)
    return true
  }

  function insideOwnCard(e: PointerEvent, target: HTMLElement): boolean {
    if (!target.closest('[data-connect-handle],[data-resize]')) return false
    const el = target.closest<HTMLElement>('[data-card-id]')
    const r = el?.getBoundingClientRect()
    return !!r && e.clientX > r.left && e.clientX < r.right && e.clientY > r.top && e.clientY < r.bottom
  }

  /** Resize and connect handles, and connection lines: the same for every pointer. */
  function startHandleGesture(e: PointerEvent, target: HTMLElement): boolean {
    if (target.closest('[data-resize]')) {
      const id = cardIdAt(target)!
      const c = doc.getCard(id)!
      if (isPositionLocked(id)) return true
      doc.markBusy([id])
      const frame = isArea(c) ? rectOf(id) : null
      startGesture(e, { kind: 'resize', id, startX: e.clientX, startY: e.clientY, w0: frame ? frame.x + frame.w - c.x : c.w, h0: frame ? frame.y + frame.h - c.y : c.h, snap: { [id]: doc.snapshot(id, c.type === 'area' ? ['w', 'h'] : ['w']) } })
      return true
    }
    const handle = target.closest('[data-connect-handle]') as HTMLElement | null
    if (handle) {
      const from = cardIdAt(target)!
      const fromSide = (handle.dataset.connectHandle || 'right') as Side
      endEdit()
      const fromItemId = handle.closest<HTMLElement>('[data-row-id]')?.dataset.rowId
      setConnectPreview({ from, fromSide, fromItemId, to: toWorld(e), target: null })
      startGesture(e, { kind: 'connect', from, fromSide, fromItemId })
      return true
    }
    const connId = (target.closest('[data-connection-id]') as HTMLElement | null)?.dataset.connectionId
    if (connId) {
      endEdit()
      if (e.shiftKey || selectMore()) toggle(connId)
      else select([connId])
      return true
    }
    return false
  }

  /** Line tool: the first card tapped is the start, the second the end. */
  function rowAt(target: Element | null, clientX?: number) {
    const row = target?.closest<HTMLElement>('[data-row-id]')
    if (!row?.dataset.rowId) return {}
    const box = row.getBoundingClientRect()
    const side: 'left' | 'right' = clientX !== undefined && clientX < box.left + box.width / 2 ? 'left' : 'right'
    return { itemId: row.dataset.rowId, side }
  }

  function connectTap(id: Id, target: Element, clientX?: number): boolean {
    const cm = connectMode()
    if (!cm) return false
    const row = rowAt(target, clientX)
    if (!cm.from) setConnectMode({ from: id, ...row })
    else {
      if (cm.from !== id) {
        const conn = connect(cm.from, id, { fromItemId: cm.itemId, fromSide: cm.side, toItemId: row.itemId, toSide: row.side })
        if (conn) haptic('drop')
      }
      setConnectMode(null)
    }
    return true
  }

  const capturedPointers = new Set<number>()
  function capture(pointerId: number) {
    try {
      vp.setPointerCapture(pointerId)
      capturedPointers.add(pointerId)
    } catch {
      // The pointer is already gone (or synthetic); events still bubble here.
    }
  }

  function startGesture(e: PointerEvent, g: Gesture) {
    gesture = g
    if (g.kind === 'pan') setPanning(true)
    capture(e.pointerId)
  }

  function toggle(id: Id) {
    const s = new Set(selection())
    if (s.has(id)) s.delete(id)
    else s.add(id)
    setSelection(s)
  }

  function beginDrag(g: Extract<Gesture, { kind: 'press' }>, e: Client) {
    endEdit()
    if (!selection().has(g.id)) {
      if (g.shift) toggle(g.id)
      else select([g.id])
    }
    const candidates = [...selection()].filter((id) => doc.getCard(id) && !hiddenByColumn(id))
    if (isPositionLocked(g.id)) {
      showToast('Position locked. Select the card and choose Unlock position.')
      gesture = null
      return
    }
    // A selected column carries its members; locked cards stay where they are.
    const selectedColumns = new Set(candidates.filter((id) => doc.getCard(id)?.type === 'column'))
    const selectedAreas = new Set(candidates.filter(id => isArea(doc.getCard(id))))
    const cardIds = candidates.filter(id => !isPositionLocked(id) && !selectedColumns.has(doc.getCard(id)?.columnId ?? '') && !selectedAreas.has(rootAreaId(id) ?? ''))
    if (cardIds.length < candidates.length) showToast('Locked positions stay in place. Columns move with their members.')
    const b = boardId()
    // Selected stickers come along, lifted above the others in their own stacking order.
    const stickers = doc.stickersOn(b).filter((s) => selection().has(s.id) && doc.canWriteObject(s) && !isPositionLocked(s.id) && !selectedAreas.has(rootAreaId(s.id) ?? '')).sort((p, q) => p.z - q.z)
    const ids = [...cardIds, ...stickers.map((s) => s.id)]
    let z = doc.maxZ(b), top = Math.max(0, ...doc.stickersOn(b).map((s) => s.z))
    const snap: Record<Id, Partial<Obj>> = {}
    const origins = new Map<Id, Vec>()
    for (const s of stickers) {
      snap[s.id] = doc.snapshot(s.id, ['x', 'y', 'z', 'areaId'])
      const areaId = rootAreaId(s.id); if (areaId) freezeArea(areaId)
      const point = worldPosition(s)
      origins.set(s.id, point)
      doc.transient(s.id, { ...point, areaId: null, z: ++top })
    }
    for (const id of cardIds) {
      const c = doc.getCard(id)!
      snap[id] = doc.snapshot(id, ['x', 'y', 'z', 'columnId', 'areaId', 'order'])
      const areaId = rootAreaId(id); if (areaId) freezeArea(areaId)
      const r = isArea(c) ? { ...worldPosition(c), w: c.w, h: c.h } : rectOf(id) ?? { x: c.x, y: c.y, w: c.w, h: c.h }
      origins.set(id, { x: r.x, y: r.y })
      // Lift out of a column and onto the top of the stack.
      doc.transient(id, { x: Math.round(r.x), y: Math.round(r.y), z: ++z, columnId: null, areaId: null } as Partial<Card>)
    }
    setDraggingIds(new Set(ids))
    doc.markBusy(ids)
    gesture = { kind: 'drag', ids, primary: selectedColumns.has(doc.getCard(g.id)?.columnId ?? '') ? doc.getCard(g.id)!.columnId! : g.id, startWorld: toWorld({ clientX: g.client.x, clientY: g.client.y }), origins, snap }
    moveGesture(e)
  }

  function onPointerMove(e: PointerEvent) {
    if (e.pointerType === 'touch') return touchMove(e)
    if (ink.move(e)) return
    lastPointer = { clientX: e.clientX, clientY: e.clientY }
    moveGesture(e)
    trackNearHandle(e)
  }

  // ---- connector handles (mouse) ---------------------------------------------
  // A handle shows only while the pointer is near its edge: an edge of the card
  // under the pointer, else the closest edge just outside a card. Never mid-card,
  // and never on the card being edited. Checked once a frame.
  type Hover = { clientX: number; clientY: number; target: Element | null }
  let nearFrame = 0
  let nearAt: Hover | null = null
  function trackNearHandle(e: PointerEvent) {
    nearAt = { clientX: e.clientX, clientY: e.clientY, target: e.target as Element | null }
    if (nearFrame) return
    nearFrame = requestAnimationFrame(() => {
      nearFrame = 0
      if (nearAt) setNearHandle(nearHandleAt(nearAt))
    })
  }
  function nearHandleAt(e: Hover): string {
    if (gesture || lod()) return ''
    const p = toWorld(e)
    const zoom = camera().zoom
    const sideOf = (id: Id) => {
      const r = id === editingId() ? null : rectOf(id)
      return r && edgeNear(r, p, 12 / zoom, 24 / zoom)
    }
    const under = domCardAt(e.target)
    if (under) {
      const side = sideOf(under)
      return side ? `${under}:${side}` : ''
    }
    let best = ''
    let bestD = Infinity
    for (const c of doc.cardsOn(boardId())) {
      if (c.columnId || hiddenByColumn(c.id)) continue
      const side = sideOf(c.id)
      if (!side) continue
      const r = rectOf(c.id)!
      const d = Math.hypot(Math.max(r.x - p.x, 0, p.x - r.x - r.w), Math.max(r.y - p.y, 0, p.y - r.y - r.h))
      if (d < bestD) {
        best = `${c.id}:${side}`
        bestD = d
      }
    }
    return best
  }

  function moveGesture(e: Client) {
    const g = gesture
    if (!g) return
    switch (g.kind) {
      case 'sticker-place': {
        if (Math.hypot(e.clientX - g.start.x, e.clientY - g.start.y) > 10) g.moved = true
        if (armedSticker()) setStickerGhost({ sticker: armedSticker()!, at: { x: e.clientX, y: e.clientY }, touch: lastPointerType === 'touch' })
        break
      }
      case 'sticker': {
        const s = g.original, delta = Math.hypot(e.clientX - g.client.x, e.clientY - g.client.y)
        if (delta < (lastPointerType === 'touch' ? 10 : 4) && !g.moved) break
        if (!g.canDrag) {
          doc.unmarkBusy([s.id])
          gesture = { kind: 'pan', last: g.client, start: g.client, target: vp, samples: [] }
          setPanning(true); moveGesture(e); break
        }
        if (!g.moved) { const areaId = rootAreaId(s.id); if (areaId) freezeArea(areaId) }
        if (!g.moved && g.action === 'move') {
          // Dragging a sticker lifts it to the front; the move's undo step restores its place.
          const others = doc.stickersOn(s.boardId).filter((o) => o.id !== s.id), top = Math.max(0, ...others.map((o) => o.z))
          if (others.length && s.z <= top) doc.transient(s.id, { z: top + 1 })
        }
        g.moved = true; select([s.id]); setManipulatingSticker(s.id)
        const point = toWorld(e)
        if (g.action === 'move') { updateBoardDrop([s.id], point); setAreaDropTarget(boardDropTarget() ? null : areaAt(point)?.id ?? null) }
        if (g.action === 'move') doc.transient(s.id, { x: Math.max(-1e6, Math.min(1e6, s.x + point.x - g.start.x)), y: Math.max(-1e6, Math.min(1e6, s.y + point.y - g.start.y)), areaId: null })
        else doc.transient(s.id, { ...transformSticker(s, g.start, point), areaId: null })
        break
      }
      case 'sticker-group': {
        if (!g.moved && Math.hypot(e.clientX - g.client.x, e.clientY - g.client.y) < (lastPointerType === 'touch' ? 10 : 4)) break
        g.moved = true; setManipulatingSticker('group')
        const { scale, turn } = ringGesture(g.pivot, g.start, toWorld(e)), next = transformStickerGroup(g.originals, g.pivot, scale, turn)
        for (const s of g.originals) { const areaId = rootAreaId(s.id); if (!g.moved && areaId) freezeArea(areaId); doc.transient(s.id, { ...next[s.id], areaId: null }) }
        setGroupTurn(g.turn + turn)
        break
      }
      case 'pan': {
        setCamera(panBy(camera(), e.clientX - g.last.x, e.clientY - g.last.y))
        g.last = { x: e.clientX, y: e.clientY }
        if (g.samples) {
          g.samples.push({ x: e.clientX, y: e.clientY, t: performance.now() })
          if (g.samples.length > 8) g.samples.shift()
        }
        break
      }
      case 'marquee': {
        const r = rectFromPoints(g.start, toWorld(e))
        setMarquee(r)
        const ids = new Set(g.base)
        for (const c of doc.cardsOn(boardId())) {
          if (c.columnId) continue
          const box = rectOf(c.id)
          if (box && (isArea(c) ? r.x <= box.x && r.y <= box.y && r.x + r.w >= box.x + box.w && r.y + r.h >= box.y + box.h : intersects(r, box))) ids.add(c.id)
        }
        for (const s of doc.stickersOn(boardId())) if (!hiddenByColumn(s.id) && intersects(r, stickerBounds(worldSticker(s)))) ids.add(s.id)
        setSelection(ids)
        break
      }
      case 'press': {
        if (Math.hypot(e.clientX - g.start.x, e.clientY - g.start.y) > DRAG_THRESHOLD) beginDrag(g, e)
        break
      }
      case 'drag': {
        const w = toWorld(e)
        let dx = w.x - g.startWorld.x
        let dy = w.y - g.startWorld.y
        // Snap the grabbed card's corner; everything else selected moves by the
        // same snapped delta, so the group keeps its shape. ⌥ bypasses.
        // Snapping lines up the grabbed card; a grabbed sticker moves freely, as it does alone.
        const snapping = snapToGrid() && !e.altKey && !!doc.getCard(g.primary)
        setSnapping(snapping)
        if (snapping) {
          const o = g.origins.get(g.primary)!
          const sx = snap(o.x + dx)
          const sy = snap(o.y + dy)
          dx = sx - o.x
          dy = sy - o.y
          const key = `${sx},${sy}`
          if (g.lastGrid !== undefined && g.lastGrid !== key) snapTick()
          g.lastGrid = key
        }
        for (const id of g.ids) {
          const o = g.origins.get(id)!
          doc.transient(id, { x: Math.round(o.x + dx), y: Math.round(o.y + dy) } as Partial<Card>)
        }
        updateBoardDrop(moveGestureIds(), w)
        const set = new Set(g.ids)
        // Columns hold cards: a drag that carries a column, ink drawn on the board or stickers never drops into one.
        const hasColumn = g.ids.some((id) => doc.getCard(id)?.type === 'column' || doc.getCard(id)?.type === 'area' || doc.getCard(id)?.type === 'ink' || !doc.getCard(id))
        const col = hasColumn || boardDropTarget() ? null : columnAt(w, set)
        setDropTarget(col ? { columnId: col.id, index: columnInsertIndex(columnChildren(col.id).filter(k => !set.has(k.id)), w.y) } : null)
        setAreaDropTarget(!boardDropTarget() && !col && !g.ids.some(id => isArea(doc.getCard(id))) ? areaAt(w, set)?.id ?? null : null)
        break
      }
      case 'resize': {
        const c = doc.getCard(g.id)!
        const min = c.type === 'area' ? 320 : c.type === 'ink' ? 8 : c.type === 'image' ? 80 : c.type === 'sketch' ? 120 : c.type === 'table' ? 200 : 160
        let w = Math.max(min, Math.round(g.w0 + (e.clientX - g.startX) / camera().zoom))
        // Snapping puts the right edge on a grid line.
        const snapping = snapToGrid() && !e.altKey
        setSnapping(snapping)
        if (snapping) {
          w = Math.max(snap(c.x + min, GRID) - c.x, snap(c.x + w) - c.x)
          if (g.lastGrid !== undefined && g.lastGrid !== w) snapTick()
          g.lastGrid = w
        }
        setResizingId(g.id)
        const areaResize = c.type === 'area'
        const dx = Math.round((e.clientX - g.startX) / camera().zoom), dy = Math.round((e.clientY - (g.startY ?? e.clientY)) / camera().zoom)
        doc.transient(g.id, { ...(!areaResize || dx ? { w } : {}), ...(areaResize && dy ? { h: Math.max(160, (g.h0 ?? c.h) + dy) } : {}) } as Partial<Card>)
        break
      }
      case 'connect': {
        setConnectPreview({ from: g.from, fromSide: g.fromSide, fromItemId: g.fromItemId, to: toWorld(e), target: snapTarget(e, g.from) })
        break
      }
    }
  }

  /** The card under the pointer (other than `from`) and its side nearest the pointer. */
  function snapTarget(e: { clientX: number; clientY: number }, from: Id): { id: Id; side: Side; itemId?: Id } | null {
    const under = document.elementFromPoint(e.clientX, e.clientY)
    const id = cardIdAt(under, e)
    if (!id || id === from) return null
    const r = rectOf(id)
    return r ? { id, side: nearestSide(r, toWorld(e)), ...rowAt(under, e.clientX) } : null
  }

  function onPointerUp(e: PointerEvent) {
    capturedPointers.delete(e.pointerId)
    if (e.pointerType === 'touch') return touchUp(e)
    if (ink.up(e)) return
    const g = gesture
    gesture = null
    boardHoverFamily = null
    setPanning(false)
    setSnapping(false)
    setResizingId(null)
    if (g) endGesture(g, e)
  }

  function endGesture(g: Gesture, e: PointerEvent) {
    if (e.type === 'pointercancel') setBoardDropTarget(null)
    if (e.type === 'pointercancel' && (g.kind === 'drag' || g.kind === 'resize')) {
      for (const [id, snap] of Object.entries(g.snap)) doc.transient(id, snap)
      doc.unmarkBusy(Object.keys(g.snap)); thawAreas(); setAreaDropTarget(null); setDropTarget(null); setDraggingIds(new Set<Id>()); clearLivePreviews()
      return
    }
    switch (g.kind) {
      case 'sticker-place': {
        if (e.type !== 'pointercancel' && !g.moved && armedSticker()) placeSticker(armedSticker()!, toWorld(e))
        else setStickerGhost(null)
        break
      }
      case 'sticker-group': {
        const ids = g.originals.map((s) => s.id)
        setBoardDropTarget(null)
        if (e.type === 'pointercancel') { for (const id of ids) doc.transient(id, g.snap[id]); setGroupTurn(g.turn) }
        else { for (const item of g.originals) { const current = doc.get(item.id); if (current?.kind === 'sticker') doc.transient(item.id, areaPlacement({ x: current.x, y: current.y }, item.areaId ? doc.getCard(item.areaId) : undefined)) } doc.commitFrom(g.snap) }
        thawAreas(); setAreaDropTarget(null)
        setManipulatingSticker(null); doc.unmarkBusy(ids)
        break
      }
      case 'sticker': {
        const id = g.original.id
        if (e.type !== 'pointercancel' && g.moved && g.action === 'move' && finishBoardDrop([id], g.snap)) break
        setBoardDropTarget(null)
        if (e.type === 'pointercancel') doc.transient(id, g.snap[id])
        else { const item = doc.get(id); if (g.moved && item?.kind === 'sticker') doc.transient(id, areaPlacement({ x: item.x, y: item.y }, g.action === 'move' ? areaAt(toWorld(e)) : g.original.areaId ? doc.getCard(g.original.areaId) : undefined)); select([id]); doc.commitFrom(g.snap) }
        thawAreas(); setAreaDropTarget(null)
        setManipulatingSticker(null); doc.unmarkBusy([id])
        break
      }
      case 'pan': {
        // In the viewer, a click (not a drag) on a board tile opens it.
        const moved = Math.hypot(e.clientX - g.start.x, e.clientY - g.start.y) > DRAG_THRESHOLD
        const hit = lod() ? doc.getCard(cardAtWorld(toWorld(e))) : null
        const open =
          (g.target.closest('[data-open-board]') as HTMLElement | null)?.dataset.openBoard ??
          (hit?.type === 'board' ? (hit as Card<'board'>).content.boardId : undefined)
        if (!moved && open && props.readOnly) openBoard(open)
        break
      }
      case 'marquee':
        setMarquee(null)
        break
      case 'press': {
        const c = doc.getCard(g.id)
        // A click on one of several selected stickers picks it alone.
        if (!c) { if (e.type !== 'pointercancel' && doc.get(g.id)?.kind === 'sticker') select([g.id]); break }
        if (g.shift) {
          // Shift-clicking another card while typing: stop typing, and keep the
          // card you were in as part of the selection.
          const typing = editingId()
          if (typing && typing !== g.id) {
            endEdit()
            select([...new Set([...selection(), typing])])
          }
          toggle(g.id)
          break
        }
        // Remembered so a double-click knows which card it landed on: pointer capture
        // retargets the dblclick to the canvas itself.
        if (e.type !== 'pointercancel') lastPress = { id: g.id, board: boardId(), at: performance.now() }
        if (c.type === 'board') {
          endEdit()
          select([g.id])
          break
        }
        // The first click selects a card, so its toolbar is reachable; clicking the
        // selected card again (or double-clicking) edits it. For a column, that's its title.
        const again = selection().size === 1 && selection().has(g.id)
        const renames = (c.type === 'column' || c.type === 'area') && !!g.target.closest('[data-edit-title]') && again
        // Zoomed out, cards are shapes on a canvas: a click selects, it can't edit.
        if (!lod() && (((c.type === 'note' || c.type === 'todo' || c.type === 'table') && again) || renames)) {
          queueEditCaret(g.client)
          beginEdit(g.id)
        } else select([g.id])
        break
      }
      case 'drag': {
        updateBoardDrop(moveGestureIds(), toWorld(e))
        if (finishBoardDrop(moveGestureIds(), g.snap)) break
        const drop = dropTarget()
        setDropTarget(null)
        setDraggingIds(new Set<Id>())
        if (drop) {
          const set = new Set(g.ids)
          const kids = columnChildren(drop.columnId).filter((k) => !set.has(k.id))
          const orders = ordersBetween(kids[drop.index - 1]?.order, kids[drop.index]?.order, g.ids.length)
          const sorted = [...g.ids].sort((a, b) => doc.getCard(a)!.y - doc.getCard(b)!.y)
          sorted.forEach((id, i) => doc.transient(id, { columnId: drop.columnId, areaId: null, order: orders[i] } as Partial<Card>))
          haptic('drop')
        }
        if (!drop && !g.ids.some(id => isArea(doc.getCard(id)))) {
          const area = areaAt(toWorld(e), new Set(g.ids))
          for (const id of g.ids) { const item = doc.get(id); if (item?.kind === 'card' || item?.kind === 'sticker') doc.transient(id, areaPlacement({ x: item.x, y: item.y }, area)) }
        }
        thawAreas(); setAreaDropTarget(null)
        const moved = doc.commitFrom(g.snap)
        doc.unmarkBusy(g.ids)
        // On touch the Undo button hides behind the selection bar: offer it here.
        if (moved && e.pointerType === 'touch' && e.type !== 'pointercancel') showToast(drop ? 'Moved into the column' : 'Moved', 3000, { label: 'Undo', run: () => doc.undo() })
        break
      }
      case 'resize':
        doc.commitFrom(g.snap)
        doc.unmarkBusy([g.id])
        break
      case 'connect': {
        setConnectPreview(null)
        const t = snapTarget(e, g.from)
        if (t) {
          const id = connect(g.from, t.id, { fromSide: g.fromSide, toSide: t.side, fromItemId: g.fromItemId, toItemId: t.itemId })
          if (id) select([id])
        }
        break
      }
    }
  }

  /** Abandon whatever is in progress and put cards back where they were (a second finger arrived). */
  function cancelGesture() {
    const g = gesture
    gesture = null
    boardHoverFamily = null
    setPanning(false)
    setSnapping(false)
    thawAreas(); setAreaDropTarget(null); setBoardDropTarget(null)
    if (!g) return
    switch (g.kind) {
      case 'sticker-place': setStickerGhost(null); break
      case 'sticker':
        doc.transient(g.original.id, g.snap[g.original.id]); doc.unmarkBusy([g.original.id]); setManipulatingSticker(null); break
      case 'sticker-group':
        for (const s of g.originals) doc.transient(s.id, g.snap[s.id])
        doc.unmarkBusy(g.originals.map((s) => s.id)); setManipulatingSticker(null); setGroupTurn(g.turn); break
      case 'tpress':
        clearTimeout(g.timer)
        break
      case 'drag':
        for (const id of g.ids) doc.transient(id, g.snap[id])
        setDraggingIds(new Set<Id>())
        setDropTarget(null)
        doc.unmarkBusy(g.ids)
        break
      case 'resize':
        doc.transient(g.id, g.snap[g.id])
        setResizingId(null)
        doc.unmarkBusy([g.id])
        break
      case 'connect':
        setConnectPreview(null)
        break
      case 'marquee':
        setSelection(g.base)
        setMarquee(null)
        break
    }
    clearLivePreviews()
  }

  // ---- touch ------------------------------------------------------------------------
  // One finger pans, even across cards, so browsing never moves anything by
  // accident. A selected card drags. Long-press lifts any card (or starts a
  // selection box on empty canvas). Two fingers pinch and pan. Tap selects;
  // tapping the selected card again edits or opens it.
  const fingers = new Map<number, Vec>()
  const editorFingers = new Set<number>()
  let lastTap: Tap | null = null
  // A quick tap anywhere (card, sticker or canvas): a finger coming back down
  // right after one, near it, is ready to slide-zoom.
  let fingerDown: (Tap & { moved: boolean }) | null = null
  let quickTap: Tap | null = null
  let zoomArm: Vec | null = null
  // The finger is on a sticker: nothing it does may select text.
  let stickerTouch = false
  function clearTouchHistory() {
    lastTap = quickTap = fingerDown = zoomArm = null
    stickerTouch = false
  }
  /** A system interruption abandons all input; a second finger only cancels
   * the current gesture, preserving both live fingers for the pinch. */
  function resetInteraction() {
    stopMomentum()
    cancelCameraAnimation()
    cancelGesture()
    fingers.clear()
    editorFingers.clear()
    clearTouchHistory()
    setSpaceHeld(false)
    stopKeepingEditFocus()
    const captured = [...capturedPointers]
    capturedPointers.clear()
    for (const id of captured) {
      try { if (vp.hasPointerCapture(id)) vp.releasePointerCapture(id) } catch { /* Already released by the browser. */ }
    }
  }
  // A paw print where the finger asked for something.
  const [paw, setPaw] = createSignal<{ x: number; y: number; n: number } | null>(null)
  let pawTimer: ReturnType<typeof setTimeout> | undefined
  function pawAt(client: Vec) {
    const p = local({ clientX: client.x, clientY: client.y })
    setPaw({ ...p, n: (paw()?.n ?? 0) + 1 })
    clearTimeout(pawTimer)
    pawTimer = setTimeout(() => setPaw(null), 560)
  }

  function touchDown(e: PointerEvent) {
    stopMomentum()
    cancelCameraAnimation()
    // On a phone a panel sheet covers most of the board: the first touch on
    // what's left of the board puts the sheet away, rather than acting behind it.
    if (phone() && !fingers.size && closePanelSheets()) {
      e.preventDefault()
      return
    }
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const now = { x: e.clientX, y: e.clientY, t: performance.now() }
    if (fingers.size === 1) {
      zoomArm = isDoubleTap(quickTap, now) ? { x: now.x, y: now.y } : null
      fingerDown = { ...now, moved: false }
    } else if (fingerDown) fingerDown.moved = true
    quickTap = null
    if (fingers.size === 2) {
      editorFingers.clear()
      zoomArm = null
      // A second finger means pinch and pan, never a line.
      ink.cancel()
      cancelGesture()
      const [[ia, a], [ib, b]] = [...fingers]
      gesture = { kind: 'pinch', ids: [ia, ib], startCam: camera(), a0: local({ clientX: a.x, clientY: a.y }), b0: local({ clientX: b.x, clientY: b.y }) }
      movedWhileEditing = true
      capture(e.pointerId)
      return
    }
    if (fingers.size > 2) return
    if (boardDrawing() && ink.down(e)) return capture(e.pointerId)
    if (startStickerGesture(e)) {
      stickerTouch = true
      // A selection left from before (an editor this touch just closed) mustn't follow the finger.
      if (!editingId()) getSelection()?.removeAllRanges()
      return
    }
    const target = e.target as HTMLElement
    // The editor owns single touches inside the card being edited (caret, selection).
    if (insideEditor(e, editingId())) {
      editorFingers.add(e.pointerId)
      // A touch on the rest of the card (an image above its caption) would blur
      // the field, and focus leaving the card ends the edit.
      if (!target.closest('textarea, input, select, label, a, button, [contenteditable], .cm-editor')) e.preventDefault()
      return
    }
    const nodrag = !!target.closest('[data-nodrag]')
    // Ours from here: no compatibility mouse events (their mousedown would steal
    // focus from an editor this touch opens), no text selection or callout.
    // Links and checkboxes keep their click.
    if (!nodrag) e.preventDefault()
    // Browsers snap a fingertip to nearby handles. A touch inside the card's
    // own box is about the card (move it), not the handle on its edge.
    if (!props.readOnly && !insideOwnCard(e, target) && startHandleGesture(e, target)) return
    const id = cardIdAt(target, e)
    if (id && !props.readOnly && connectTap(id, target, e.clientX)) { e.preventDefault(); return }
    const p = { x: e.clientX, y: e.clientY }
    gesture = { kind: 'tpress', id, start: p, last: p, target, pointerId: e.pointerId, nodrag, timer: setTimeout(longPress, LONG_PRESS_MS) }
    // Links and checkboxes keep their own click until the finger moves.
    if (!nodrag) capture(e.pointerId)
  }

  function longPress() {
    const g = gesture
    // A second tap held still is a slide-zoom waiting to happen, not a lift.
    if (g?.kind !== 'tpress' || props.readOnly || zoomArm) return
    if (g.nodrag && g.target.closest('.chat-note, .chat-preview')) return
    capture(g.pointerId)
    haptic('lift')
    pawAt(g.last)
    const at = { clientX: g.last.x, clientY: g.last.y }
    if (g.id) {
      beginDrag({ kind: 'press', id: g.id, start: g.start, shift: selectMore(), target: g.target, client: g.start }, at)
      return
    }
    endEdit()
    setConnectMode(null)
    const base = new Set(selectMore() ? selection() : [])
    setSelection(base)
    const start = toWorld(at)
    gesture = { kind: 'marquee', start, base }
    setMarquee({ x: start.x, y: start.y, w: 0, h: 0 })
  }

  function touchMove(e: PointerEvent) {
    if (!fingers.has(e.pointerId)) return
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (fingerDown && Math.hypot(e.clientX - fingerDown.x, e.clientY - fingerDown.y) > TOUCH_SLOP) fingerDown.moved = true
    if (ink.move(e)) return
    const g = gesture
    if (!g) return
    if (g.kind === 'tzoom') {
      setCamera(zoomAt(g.startCam, g.anchor, g.startCam.zoom * Math.exp((g.startY - e.clientY) * TAP_ZOOM_RATE)))
      return
    }
    // Double-tap, hold and slide: zoom, whatever the finger came down on.
    if (zoomArm && fingers.size === 1 && undecided(g) && Math.hypot(e.clientX - zoomArm.x, e.clientY - zoomArm.y) > TOUCH_SLOP) {
      const anchor = local({ clientX: zoomArm.x, clientY: zoomArm.y })
      cancelGesture()
      capture(e.pointerId)
      gesture = { kind: 'tzoom', anchor, startY: e.clientY, startCam: camera() }
      movedWhileEditing = true
      haptic('tick')
      return
    }
    if (g.kind === 'pinch') {
      const a = fingers.get(g.ids[0])
      const b = fingers.get(g.ids[1])
      if (a && b) setCamera(pinchCamera(g.startCam, g.a0, g.b0, local({ clientX: a.x, clientY: a.y }), local({ clientX: b.x, clientY: b.y })))
      return
    }
    if (g.kind === 'tpress') {
      const scroller = g.nodrag ? g.target.closest<HTMLElement>('.chat-messages, .chat-context, .chat-task-draft, .chat-preview') : null
      if (scroller) {
        if (Math.hypot(e.clientX - g.start.x, e.clientY - g.start.y) > TOUCH_SLOP) {
          clearTimeout(g.timer)
          scroller.scrollTop -= e.clientY - g.last.y
        }
        g.last = { x: e.clientX, y: e.clientY }
        return
      }
      g.last = { x: e.clientX, y: e.clientY }
      if (Math.hypot(e.clientX - g.start.x, e.clientY - g.start.y) <= TOUCH_SLOP) return
      clearTimeout(g.timer)
      capture(g.pointerId)
      if (g.id && !props.readOnly && !selectMore() && selection().has(g.id) && editingId() !== g.id) {
        return beginDrag({ kind: 'press', id: g.id, start: g.start, shift: false, target: g.target, client: g.start }, e)
      }
      // Pan from where the finger went down, so the board stays under it.
      gesture = { kind: 'pan', last: g.start, start: g.start, target: g.target, samples: [] }
      movedWhileEditing = true
      setPanning(true)
    }
    moveGesture(e)
  }

  /** Whether a touch hasn't yet become a pan, drag or turn. */
  function undecided(g: Gesture) {
    return g.kind === 'tpress' || g.kind === 'press' || ((g.kind === 'sticker' || g.kind === 'sticker-group') && !g.moved)
  }

  function touchUp(e: PointerEvent) {
    fingers.delete(e.pointerId)
    editorFingers.delete(e.pointerId)
    if (!fingers.size) {
      const t = performance.now()
      // A tap that placed a sticker is done: dragging the new sticker straight away moves it.
      quickTap = fingerDown && !fingerDown.moved && e.type !== 'pointercancel' && gesture?.kind !== 'sticker-place' && t - fingerDown.t < 300 ? { x: e.clientX, y: e.clientY, t } : null
      fingerDown = null
      zoomArm = null
      stickerTouch = false
    }
    if (ink.up(e)) return
    const g = gesture
    if (!g) return
    if (g.kind === 'pinch') {
      if (!g.ids.includes(e.pointerId)) return
      // One finger lifted: keep panning with the other, no jump.
      const rest = [...fingers.values()][0]
      gesture = rest ? { kind: 'pan', last: rest, start: rest, target: vp, samples: [] } : null
      setPanning(!!rest)
      return
    }
    if (fingers.size) return
    gesture = null
    setPanning(false)
    setSnapping(false)
    setResizingId(null)
    const cancelled = e.type === 'pointercancel'
    switch (g.kind) {
      case 'tpress':
        clearTimeout(g.timer)
        if (!cancelled) touchTap(g, e)
        break
      case 'pan':
        if (!cancelled && g.samples) flick(g.samples)
        break
      case 'tzoom':
        lastTap = quickTap = null
        break
      default:
        endGesture(g, e)
    }
  }

  function touchTap(g: Extract<Gesture, { kind: 'tpress' }>, e: PointerEvent) {
    const t = { x: e.clientX, y: e.clientY, t: performance.now() }
    const double = isDoubleTap(lastTap, t)
    lastTap = double ? null : t
    if (props.readOnly) {
      const c = g.id ? doc.getCard(g.id) : null
      if (c?.type === 'board') openBoard((c as Card<'board'>).content.boardId)
      return
    }
    // Links, checkboxes and buttons inside cards handle their own click.
    if (g.nodrag) return
    if (!g.id) {
      if (double && !editingId() && !connectMode()) {
        // Zoomed out there's no DOM to type into: come in first, inside the
        // touch, so the editor mounts and focuses while iOS still allows a keyboard.
        pawAt({ x: e.clientX, y: e.clientY })
        haptic('success')
        createNoteAt(e)
        return
      }
      endEdit()
      setConnectMode(null)
      clearSelection()
      return
    }
    const c = doc.getCard(g.id)
    if (!c) return
    if (selectMore()) {
      endEdit()
      toggle(g.id)
      return
    }
    // A fingertip is bigger than a checkbox: a tap near one ticks it.
    if (!lod() && editingId() !== g.id) {
      const box = checkboxNear(g.id, e)
      if (box) {
        box.click()
        // The browser's own click for this tap may snap to the same box and undo it.
        swallowNextClick()
        haptic('tick')
        return
      }
    }
    const again = selection().size === 1 && selection().has(g.id)
    if (!again) {
      endEdit()
      select([g.id])
      return
    }
    if (c.type === 'board') return openBoard((c as Card<'board'>).content.boardId)
    const isTitle = !!g.target.closest('[data-edit-title]')
    if (!lod() && (c.type === 'note' || c.type === 'todo' || c.type === 'table' || ((c.type === 'column' || c.type === 'area') && isTitle) || (c.type === 'image' && double))) {
      // Synchronously, inside the touch: iOS only raises the keyboard for focus it can tie to a gesture.
      touchEdit(g.id, { x: e.clientX, y: e.clientY })
    }
    // A colour card has no caret: a double tap just opens its panel.
    // A sketch opens its editor on a double tap, like a double-click.
    else if (!lod() && (c.type === 'swatch' || c.type === 'sketch' || isExtensionCard(c)) && double) beginEdit(g.id)
  }

  function swallowNextClick() {
    const stop = (ev: Event) => {
      // Our own box.click() for a quick next tap is not the browser's echo of this one.
      if (!ev.isTrusted) return
      ev.preventDefault()
      ev.stopPropagation()
      off()
    }
    const off = () => {
      window.removeEventListener('click', stop, true)
      clearTimeout(timer)
    }
    window.addEventListener('click', stop, true)
    const timer = setTimeout(off, 500)
  }

  function checkboxNear(id: Id, e: Client): HTMLInputElement | null {
    const boxes = cardEl(id)?.querySelectorAll<HTMLInputElement>('input.todo-check:not(:disabled), input.task-check:not(:disabled)')
    // Only the gutter beside a box, on that item's first line: taps on the text or the
    // title select the card. Zoomed out the rows are too thin to guess, so hit the box.
    const reach = camera().zoom < 0.6 ? 4 : CHECK_REACH
    let best: HTMLInputElement | null = null
    let bestD = Infinity
    for (const b of boxes ?? []) {
      const r = b.getBoundingClientRect()
      const row = b.parentElement!.getBoundingClientRect()
      const bottom = r.bottom + Math.max(4, r.top - row.top)
      if (e.clientY < row.top || e.clientY > bottom || e.clientX < r.left - reach || e.clientX > r.right + 8) continue
      const d = Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2))
      if (d <= bestD) {
        best = b
        bestD = d
      }
    }
    return best
  }

  function createNoteAt(e: Client) {
    const at = toWorld(e)
    revealCreationPoint(at, local(e))
    createCard('note', { at })
  }

  function onDblClick(e: MouseEvent) {
    if (props.readOnly || boardDrawing() || stickerAt(toWorld(e)) || armedSticker()) return
    // Touch double-taps are handled in touchTap; Chrome also sends a dblclick for them.
    if (lastPointerType === 'touch') return
    if (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || spaceHeld() || connectMode() || editingId()) return
    const target = e.target as HTMLElement
    const pressed = lastPress
    if (pressed && pressed.board === boardId() && performance.now() - pressed.at < 500) {
      const card = doc.getCard(pressed.id)
      if (card?.type === 'board') {
        e.preventDefault()
        lastPress = null
        openBoard((card as Card<'board'>).content.boardId)
        return
      }
      // An image types its caption right under it; a colour card opens its panel; a sketch opens its editor.
      if (card && (card.type === 'image' || card.type === 'swatch' || card.type === 'sketch' || isExtensionCard(card)) && !lod()) {
        e.preventDefault()
        lastPress = null
        beginEdit(card.id)
        return
      }
      // Any other card: the press already selected or began editing it. Never drop a new note on top.
      if (card) return
    }
    if (target.closest('[data-card-id],[data-connection-id]')) return
    if (lod() && cardAtWorld(toWorld(e))) return
    createNoteAt(e)
  }

  // ---- wheel + pinch -------------------------------------------------------------
  let wheelAcc = { dx: 0, dy: 0, zoom: 1, anchor: { x: 0, y: 0 } }
  let wheelFrame = 0
  function onWheel(e: WheelEvent) {
    // The conversation is a scrollable note. Modified wheel gestures still zoom the board.
    if (!e.ctrlKey && !e.metaKey && (e.target as Element)?.closest('.chat-messages, .chat-context, .chat-task-draft, .chat-preview, .chat-composer textarea')) return
    e.preventDefault()
    cancelCameraAnimation()
    stopMomentum()
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? vp.clientHeight : 1
    if (e.ctrlKey || e.metaKey) {
      wheelAcc.zoom *= Math.exp(-e.deltaY * unit * (e.ctrlKey && !e.metaKey ? 0.01 : 0.002))
      wheelAcc.anchor = local(e)
    } else {
      wheelAcc.dx += (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * unit
      wheelAcc.dy += (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * unit
    }
    wheelFrame ||= requestAnimationFrame(() => {
      wheelFrame = 0
      let c = camera()
      if (wheelAcc.zoom !== 1) c = zoomAt(c, wheelAcc.anchor, c.zoom * wheelAcc.zoom)
      if (wheelAcc.dx || wheelAcc.dy) c = panBy(c, -wheelAcc.dx, -wheelAcc.dy)
      setCamera(c)
      wheelAcc = { dx: 0, dy: 0, zoom: 1, anchor: wheelAcc.anchor }
    })
  }

  // Safari/WebKit (and so Tauri) report trackpad pinch as gesture events. iOS
  // sends them for two-finger touches too; those are already a pointer pinch,
  // so only stop the page from zooming.
  let gestureZoom = 1
  const onGestureStart = (e: Event) => {
    e.preventDefault()
    gestureZoom = camera().zoom
    if (fingers.size) return
    cancelCameraAnimation()
    stopMomentum()
  }
  const onGestureChange = (e: Event) => {
    e.preventDefault()
    if (fingers.size) return
    cancelCameraAnimation()
    stopMomentum()
    const ge = e as Event & { scale: number; clientX: number; clientY: number }
    setCamera(zoomAt(camera(), local(ge), gestureZoom * ge.scale))
  }
  const onGestureEnd = (e: Event) => e.preventDefault()

  /** A pan released at speed keeps gliding. */
  function flick(samples: Tap[]) {
    const now = performance.now()
    const recent = samples.filter((s) => now - s.t < 100)
    if (recent.length < 2) return
    const a = recent[0]
    const b = recent[recent.length - 1]
    const dt = Math.max(1, b.t - a.t)
    const v = { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt }
    if (Math.hypot(v.x, v.y) > 0.3) startMomentum(v)
  }

  // ---- keyboard: space-to-pan -------------------------------------------------------
  const typing = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.('input,textarea,[contenteditable="true"]')
  const onGestureEscape = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || (!armedSticker() && !gesture)) return
    e.preventDefault(); e.stopImmediatePropagation(); cancelGesture(); cancelStickerPlacement()
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.code === 'Space' && !e.defaultPrevented && !typing(e.target) && !(e.target as Element | null)?.closest?.('button,a,select,[role="button"]') && !editingId()) {
      e.preventDefault()
      setSpaceHeld(true)
    }
  }
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.code === 'Space') setSpaceHeld(false)
  }

  // ---- paste + drop -----------------------------------------------------------------
  const centerWorld = () => {
    const v = viewport()
    return screenToWorld(camera(), { x: v.width / 2, y: v.height / 2 })
  }
  const onCopy = (e: ClipboardEvent) => {
    if (props.readOnly || editingId() || (typing(e.target) && !isClipProxy(e.target)) ||
      (e.target as Element | null)?.closest?.('.trash, .menu, [role="dialog"], [role="alertdialog"]')) return
    const stickers = [...selection()].map(doc.get).filter(usableSticker)
    if (!stickers.length || stickers.length !== selection().size || !e.clipboardData) return
    e.clipboardData.setData('application/x-doggynote-stickers', JSON.stringify(stickers.map(s => ({ ...worldSticker(s), areaId: null }))))
    e.clipboardData.setData('text/plain', stickers.map((s) => s.content.emoji).join(' '))
    e.preventDefault()
  }
  // Pastes land under the mouse when it's over the board, else in the middle.
  let lastPointer: { clientX: number; clientY: number } | null = null
  const onPaste = (e: ClipboardEvent) => {
    if (props.readOnly || editingId() || (typing(e.target) && !isClipProxy(e.target)) ||
      (e.target as Element | null)?.closest?.('.trash, .menu, [role="dialog"], [role="alertdialog"]')) return
    const data = e.clipboardData?.getData('application/x-doggynote-stickers')
    if (data) {
      e.preventDefault()
      try {
        if (data.length > 256_000) return
        const values: unknown = JSON.parse(data)
        if (!Array.isArray(values) || values.length > 100 || !values.every(usableSticker)) return
        const top = Math.max(0, ...doc.stickersOn(boardId()).map((s) => s.z))
        const copies: Sticker[] = values.map((s, i) => ({ ...s, id: newId(), boardId: boardId(), ...areaPlacement({ x: s.x + 20, y: s.y + 20 }, areaAt({ x: s.x + s.w / 2 + 20, y: s.y + 20 })), z: top + i + 1, purged: false, deletedAt: null, createdAt: Date.now() }))
        doc.commit(copies.map(doc.createChange)); select(copies.map((s) => s.id))
      } catch { showToast('This sticker copy could not be pasted. Try copying it again.') }
      return
    }
    const at = lastPointer ? toWorld(lastPointer) : centerWorld()
    const column = lastPointer ? columnAt(at, new Set()) : null
    if (handleCanvasPaste(e.clipboardData, at, column?.id)) e.preventDefault()
  }

  // iOS starts its own text selection from a held, moving finger; cancelling the
  // pointer events doesn't stop it. A touch the canvas owns never selects text.
  const onSelectStart = (e: Event) => { if (gesture && lastPointerType === 'touch') e.preventDefault() }
  const onTouchMoveNative = (e: TouchEvent) => { if (stickerTouch || gesture?.kind === 'tzoom') e.preventDefault() }

  onCleanup(() => { cancelBoardMoveMotion(); resetInteraction(); cancelStickerPlacement() })
  onMount(() => {
    const finishOutside = (e: PointerEvent) => {
      if (!e.composedPath().includes(vp) && (fingers.has(e.pointerId) || capturedPointers.has(e.pointerId))) onPointerUp(e)
    }
    const lostCapture = (e: PointerEvent) => {
      // Implicit capture loss follows a normal pointerup as well. Only reset
      // when this pointer is still active, not a new gesture started by the up.
      if (capturedPointers.has(e.pointerId) || fingers.has(e.pointerId)) resetInteraction()
    }
    const hidden = () => { if (document.hidden) resetInteraction() }
    const ro = new ResizeObserver(measure)
    ro.observe(vp)
    vp.addEventListener('wheel', onWheel, { passive: false })
    vp.addEventListener('touchmove', onTouchMoveNative, { passive: false })
    vp.addEventListener('lostpointercapture', lostCapture)
    window.addEventListener('pointerup', finishOutside, true)
    window.addEventListener('pointercancel', finishOutside, true)
    window.addEventListener('blur', resetInteraction)
    document.addEventListener('visibilitychange', hidden)
    document.addEventListener('selectstart', onSelectStart)
    vp.addEventListener('gesturestart', onGestureStart)
    vp.addEventListener('gesturechange', onGestureChange)
    vp.addEventListener('gestureend', onGestureEnd)
    window.addEventListener('keydown', onGestureEscape, true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('keydown', noteTab, true)
    window.addEventListener('keyup', forgetTab, true)
    window.addEventListener('pointerdown', forgetTab, true)
    document.addEventListener('paste', onPaste)
    document.addEventListener('copy', onCopy)
    onCleanup(() => {
      cancelCameraAnimation()
      stopMomentum()
      cancelAnimationFrame(wheelFrame)
      ro.disconnect()
      vp.removeEventListener('wheel', onWheel)
      vp.removeEventListener('touchmove', onTouchMoveNative)
      vp.removeEventListener('lostpointercapture', lostCapture)
      window.removeEventListener('pointerup', finishOutside, true)
      window.removeEventListener('pointercancel', finishOutside, true)
      window.removeEventListener('blur', resetInteraction)
      document.removeEventListener('visibilitychange', hidden)
      document.removeEventListener('selectstart', onSelectStart)
      vp.removeEventListener('gesturestart', onGestureStart)
      vp.removeEventListener('gesturechange', onGestureChange)
      vp.removeEventListener('gestureend', onGestureEnd)
      window.removeEventListener('keydown', onGestureEscape, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('keydown', noteTab, true)
      window.removeEventListener('keyup', forgetTab, true)
      window.removeEventListener('pointerdown', forgetTab, true)
      document.removeEventListener('paste', onPaste)
      document.removeEventListener('copy', onCopy)
    })
  })

  const transform = () => {
    const c = camera()
    // 2D on purpose: in WebKit (the desktop app) a 3D transform pins the world
    // to a GPU layer rasterized once at 1×, so zooming in stretches a bitmap
    // and text goes soft. A 2D transform re-renders sharp once motion stops.
    return `translate(${-c.x * c.zoom}px, ${-c.y * c.zoom}px) scale(${c.zoom})`
  }

  const marqueeStyle = () => {
    const m = marquee()!
    const c = camera()
    return {
      left: `${(m.x - c.x) * c.zoom}px`,
      top: `${(m.y - c.y) * c.zoom}px`,
      width: `${m.w * c.zoom}px`,
      height: `${m.h * c.zoom}px`,
    }
  }

  // Tab onto the board goes straight to a card; a click on empty canvas doesn't pick one.
  let tabbed = false
  const noteTab = (e: KeyboardEvent) => { tabbed = e.key === 'Tab' }
  const forgetTab = () => { tabbed = false }

  return (
    <div
      ref={vp}
      class="viewport"
      data-testid="canvas"
      tabIndex={0}
      aria-label={props.readOnly ? 'Board' : 'Board. Tab goes to the cards.'}
      aria-describedby={props.readOnly ? undefined : 'canvas-keys'}
      onKeyDown={(e) => {
        if (props.readOnly || !connectMode() || (e.key !== 'Enter' && e.key !== ' ')) return
        const id = cardIdAt(e.target)
        if (id && connectTap(id, e.target)) { e.preventDefault(); e.stopPropagation() }
      }}
      onFocus={(e) => { if (e.target === vp && tabbed && !props.readOnly && !vp.contains(e.relatedTarget as Node | null)) enterBoard() }}
      style={dots()}
      classList={{ panning: panning(), moving: moving(), snapping: snapping(), 'snap-on': snapToGrid(), connecting: !!connectPreview(), 'space-held': spaceHeld(), lod: lod(), 'connect-mode': !!connectMode(), readonly: props.readOnly, 'board-drawing': boardDrawing() && !props.readOnly }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerLeave={(e) => { if (e.pointerType !== 'touch') { lastPointer = null; nearAt = null; setNearHandle('') } }}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onLostPointerCapture={(e) => { if (ink.active()) ink.up(e) }}
      onDblClick={onDblClick}
      onContextMenu={(e) => {
        // Long-press lifts cards on touch; editing fields keep their native menu.
        const target = e.target as Element
        if (target.closest('input,textarea,[contenteditable="true"],.cm-editor')) return
        if (lastPointerType === 'touch') { e.preventDefault(); return }
        if (target.closest('a')) return
        const id = cardIdAt(target, e)
        const sticker = stickerAt(toWorld(e), false)
        const card = sticker ?? (id ? doc.getCard(id) : undefined)
        if (!card && target.closest('button,[data-nodrag]')) return
        const canPing = liveState() === 'live' && peers().length > 0
        // Empty canvas offers Paste on a board you can edit.
        const canPaste = !props.readOnly && doc.canWriteObject(doc.getBoard(boardId()))
        if ((!card || props.readOnly) && !canPing && !canPaste) return
        e.preventDefault()
        endEdit()
        if (card && !props.readOnly && !selection().has(card.id)) select([card.id])
        const world = toWorld(e)
        setContextPoint({ ...world, screenX: e.clientX, screenY: e.clientY, cardId: props.readOnly ? null : card?.id ?? null, columnId: columnAt(world, new Set())?.id, returnTo: (card && (cardEl(card.id) || document.querySelector<HTMLElement>(`[data-sticker-id="${CSS.escape(card.id)}"] .sticker-accessible-pick`))) || vp })
      }}
      onDragOver={(e) => {
        if (!props.readOnly) e.preventDefault()
      }}
      onDrop={(e) => {
        if (props.readOnly) return
        e.preventDefault()
        handleCanvasDrop(e, toWorld(e))
      }}
    >
      <Show when={!props.readOnly}><p id="canvas-keys" class="save-label-quiet">Option or Alt with the arrow keys moves between cards. The arrow keys move the selected card. Enter edits a card or opens a board.</p></Show>
      <CollaborationOverlay />
      <Show when={!props.readOnly}><MoveBoardPickerHost /></Show>
      <Show when={boardDropTarget()}>{target => <div class="board-move-target" data-testid="board-drop-target" style={boardDropStyle()}><span class="board-move-hint" role="status">{target().count === 1 ? 'Add to this board' : `Add ${target().count} items to this board`}</span></div>}</Show>
      <Show when={contextPoint()} keyed>{(point) => <CardContextMenu point={point} close={() => setContextPoint(null)} />}</Show>
      <div class="world" data-testid="world" style={{ transform: transform() }}>
        <Show when={snapping()}>
          <GridGlow />
        </Show>
        <div class="card-layer">
        <Connections geometry={connectionGeometry} />
        <Show when={!lod()}>
          <For each={visible()}>{(c) => <CardView card={c} lod={false} readOnly={props.readOnly} />}</For>
        </Show>
        </div>
        <Connections geometry={connectionGeometry} foreground />
        <StickerLayer readOnly={props.readOnly} />
        <BoardInkPreview mark={ink.preview()} />
      </div>
      <Show when={!props.readOnly}>
        <BoardInkBar />
      </Show>
      <Show when={lod()}>
        <LodLayer />
      </Show>
      <Show when={marquee()}>
        <div class="marquee" style={marqueeStyle()} />
      </Show>
      <Show when={paw()} keyed>
        {(p) => (
          <div class="paw-ripple" style={{ left: `${p.x}px`, top: `${p.y}px` }} aria-hidden="true">
            <BoardIconSvg icon="paw" size={30} />
          </div>
        )}
      </Show>
      <Show when={!doc.cardsOn(boardId()).length && !doc.stickersOn(boardId()).length}>
        <div class="empty">
          <p class="empty-title">{props.readOnly ? 'This board is empty' : `Nothing in this ${boardId() === 'home' ? COPY.home : 'board'} yet`}</p>
          <Show when={!props.readOnly}>
            <p class="empty-sub">{touch() ? (phone() ? COPY.emptyTouch : COPY.emptyTouchTablet) : 'Double-click anywhere to add a note, or drag something in from the left.'}</p>
            <Show when={touch()}>
              <p class="empty-sub">{COPY.emptyHintTouch}</p>
            </Show>
          </Show>
        </div>
      </Show>
    </div>
  )
}

// ---- editing on touch ------------------------------------------------------------

/** Cards edited in a panel or editor of their own, with no caret on the card and no keyboard to make room for. */
const panelEdit = (id: Id) => { const c = doc.getCard(id); return c?.type === 'swatch' || c?.type === 'sketch' || isExtensionCard(c) }
let movedWhileEditing = false
/** Phones and short touch screens get the editing camera and keyboard handling. */
const focusEdits = () => touch() && (phone() || visibleArea().height < 600)

/** A table's grips hang this far (board px) over its top and left edges; the edit camera frames them with the card. */
const GRIPS_OUTSIDE = 40
const editRect = (id: Id, r: Rect): Rect => (doc.getCard(id)?.type === 'table' ? { x: r.x - GRIPS_OUTSIDE, y: r.y - GRIPS_OUTSIDE, w: r.w + GRIPS_OUTSIDE, h: r.h + GRIPS_OUTSIDE } : r)

/** The part of the canvas the keyboard and the edit dock leave visible, in canvas px. */
function editRoom() {
  const v = viewport()
  const vis = visibleArea()
  const top = Math.max(0, vis.top - v.top)
  const dockType = doc.getCard(editingId())?.type
  const dock = dockType === 'note' || dockType === 'table' ? EDIT_DOCK : 0
  const bottom = Math.min(v.height, vis.top + vis.height - v.top) - dock
  return { width: v.width, top, bottom }
}

/** Edit a card from touch. Zoomed out it isn't DOM yet, so jump in first (no animation) to mount the editor now. */
export function touchEdit(id: Id, caret?: Vec) {
  const r = rectOf(id)
  if (r && focusEdits() && camera().zoom < LOD_ZOOM) setCamera(editCamera(editRect(id, r), editRoom(), camera()))
  // Queue the caret first: the editor mounts (and reads it) inside beginEdit.
  if (caret) queueEditCaret(caret)
  beginEdit(id)
  const el = cardEl(id)
  // iOS only raises the keyboard for focus inside the touch, so focus the field
  // here rather than relying on when the editor's onMount runs.
  const field = el?.querySelector<HTMLTextAreaElement>('textarea.image-caption-input, textarea.table-input')
  if (field && document.activeElement !== field) field.focus({ preventScroll: true })
  if (el) keepEditFocus(id, el)
}

/**
 * The browser's own mouse events for a tap must not take focus from the field it
 * just opened. iOS answers a double-tap with a mousedown and dblclick on what's
 * under the finger (the picture, for a caption), and a mousedown on something
 * that can't take focus blurs the field and drops the keyboard.
 * - On the card being edited, for the whole edit: nothing else there should take
 *   focus, however late the mousedown comes (a slow phone, a later tap on the picture).
 * - Anywhere else, only for a moment after the tap: the camera glides the card
 *   away, so the tap's own mousedown can land on the board.
 * Fields and the note editor keep their mousedown (caret placement).
 */
let stopKeepingEditFocus = () => {}
function keepEditFocus(id: Id, card: HTMLElement, ms = 600) {
  stopKeepingEditFocus()
  const until = performance.now() + ms
  const stop = (e: MouseEvent) => {
    if (editingId() !== id) return off()
    const t = e.target as Element | null
    if (!e.isTrusted || !t || t.closest('textarea, input, select, [contenteditable], .cm-editor')) return
    if (card.contains(t) || (performance.now() <= until && !t.closest('[data-nodrag], button, a, label'))) e.preventDefault()
  }
  // Ends with the edit (at the next mousedown after it), or when another edit starts.
  const off = () => window.removeEventListener('mousedown', stop, true)
  window.addEventListener('mousedown', stop, true)
  stopKeepingEditFocus = off
}

function caretRect(within: HTMLElement): DOMRect | null {
  const active = document.activeElement as HTMLElement | null
  if (active && within.contains(active) && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT')) return active.getBoundingClientRect()
  // An extension's page is out of reach: it reports where its field is (ExtensionCard.tsx).
  if (active instanceof HTMLIFrameElement && within.contains(active)) {
    if (!active.dataset.field) return null
    const r = active.getBoundingClientRect(), z = camera().zoom, [top, bottom] = active.dataset.field.split(' ').map(Number) as [number, number]
    return new DOMRect(r.left, r.top + top * z, r.width, (bottom - top) * z)
  }
  const sel = document.getSelection()
  if (!sel?.rangeCount || !sel.focusNode || !within.contains(sel.focusNode)) return null
  const range = sel.getRangeAt(0).cloneRange()
  range.collapse(false)
  const rect = range.getClientRects()[0]
  if (rect) return rect
  const node = sel.focusNode.nodeType === Node.ELEMENT_NODE ? (sel.focusNode as Element) : sel.focusNode.parentElement
  return node?.getBoundingClientRect() ?? null
}

/** A native text range owns its screen position until it collapses again. */
function hasEditSelection(): boolean {
  const id = editingId(), el = id ? cardEl(id) : null, range = document.getSelection()
  return !!el && !!range && !range.isCollapsed && el.contains(range.anchorNode) && el.contains(range.focusNode)
}

/**
 * How far (screen px, + is down) the caret sits outside the room between the top
 * of the screen and the keyboard, were the camera at `at`. 0 when it's in view.
 */
function caretShift(at: Camera): number {
  const id = editingId()
  const el = id ? cardEl(id) : null
  const caret = el ? caretRect(el) : null
  if (!caret) return 0
  const v = viewport()
  const now = camera()
  // The caret in board units, then on screen under `at`.
  const y = (px: number) => (now.y + (px - v.top) / now.zoom - at.y) * at.zoom
  const top = y(caret.top)
  const bottom = y(caret.bottom)
  const room = editRoom()
  const margin = 20
  if (bottom > room.bottom - margin) return bottom - (room.bottom - margin)
  if (top < room.top + margin) return top - (room.top + margin)
  return 0
}

/** Pan just enough to keep the caret between the top of the screen and the keyboard. */
function revealCaret() {
  if (hasEditSelection()) return
  // The edit glide checks again when it lands.
  if (anim) return
  const dy = -caretShift(camera())
  if (Math.abs(dy) > 1) {
    cancelCameraAnimation()
    setCamera(panBy(camera(), 0, dy))
  }
}

/** Keep the caret (a table's active cell) above the keyboard after the editor moved it. */
export function revealEditCaret() {
  requestAnimationFrame(revealCaret)
}

/** After entering edit mode from a click, the editor places its caret at the click. */
let pendingCaret: Vec | null = null
function queueEditCaret(p: Vec) {
  pendingCaret = p
}
export function takeEditCaret(): Vec | null {
  const p = pendingCaret
  pendingCaret = null
  return p
}

/** Overview cards have no editor DOM. Zoom synchronously inside the initiating click or tap. */
export function revealCreationPoint(world: Vec, anchor: Vec) {
  if (camera().zoom >= LOD_ZOOM) return
  cancelCameraAnimation()
  setCamera({ x: world.x - anchor.x, y: world.y - anchor.y, zoom: 1 })
}

export function zoomBy(factor: number) {
  const v = viewport()
  const c = camera()
  animateCamera(zoomAt(c, { x: v.width / 2, y: v.height / 2 }, clampZoom(c.zoom * factor)))
}

export function zoomTo(zoom: number) {
  const v = viewport()
  animateCamera(zoomAt(camera(), { x: v.width / 2, y: v.height / 2 }, zoom))
}

export function zoomToFit() {
  const v = viewport()
  const rects = doc.cardsOn(boardId()).filter(c => !c.columnId).flatMap(c => { const r = rectOf(c.id); return r ? [r] : [] })
  rects.push(...doc.stickersOn(boardId()).filter(s => !hiddenByColumn(s.id)).map(s => stickerBounds(worldSticker(s))))
  const b = union(rects)
  if (b) animateCamera(fitCamera(b, v.width, v.height))
}

let momentum = 0
function startMomentum(v: Vec) {
  stopMomentum()
  let prev = performance.now()
  const step = (now: number) => {
    const r = momentumStep(v, Math.min(32, now - prev))
    prev = now
    v = r.v
    setCamera(panBy(camera(), r.delta.x, r.delta.y))
    momentum = Math.hypot(v.x, v.y) > 0.02 ? requestAnimationFrame(step) : 0
  }
  momentum = requestAnimationFrame(step)
}
export function stopMomentum() {
  cancelAnimationFrame(momentum)
  momentum = 0
}

let anim = 0
let cameraAnimation = 0
let removeMotionListener: (() => void) | undefined
export function cancelCameraAnimation() {
  cameraAnimation++
  cancelAnimationFrame(anim)
  anim = 0
  removeMotionListener?.()
  removeMotionListener = undefined
}

/**
 * Pan (never zoom) so a card's whole height is on screen, clear of the phone's
 * bottom bars. A card taller than the room shows its top.
 */
/** Pan so a card clears the bars. `from` (board units below the card's top) is the
 *  part that matters most, for a card taller than the room. */
export function revealCard(id: Id, from = 0) {
  const r = rectOf(id)
  if (!r) return
  const cam = camera()
  const room = viewport().height - (phone() ? 150 : 24)
  const top = (r.y + from - cam.y) * cam.zoom
  const bottom = (r.y + r.h - cam.y) * cam.zoom
  const dy = bottom > room ? Math.min(bottom - room, top - 16) : top < 16 ? top - 16 : 0
  if (Math.abs(dy) >= 2) animateCamera({ ...cam, y: cam.y + dy / cam.zoom }, 260)
}

/** Ease the camera to a target. Short and springy: it should feel physical, not slow. */
export function animateCamera(to: { x: number; y: number; zoom: number }, ms = 220, done?: () => void) {
  cancelCameraAnimation()
  stopMomentum()
  const version = cameraAnimation
  const reduce = matchMedia('(prefers-reduced-motion: reduce)')
  const finish = () => {
    if (version !== cameraAnimation) return
    cancelCameraAnimation()
    setCamera(to)
    done?.()
  }
  const land = () => {
    if (version !== cameraAnimation) return
    cancelAnimationFrame(anim)
    setCamera(to)
    // Focus callbacks may need the card DOM mounted at the new camera first.
    anim = requestAnimationFrame(finish)
  }
  const preference = () => { if (reduce.matches) land() }
  reduce.addEventListener('change', preference)
  removeMotionListener = () => reduce.removeEventListener('change', preference)
  if (reduce.matches || ms <= 0) return land()
  const from = camera()
  const t0 = performance.now()
  const ease = (t: number) => 1 - Math.pow(1 - t, 3)
  const step = (now: number) => {
    if (version !== cameraAnimation) return
    if (reduce.matches) return land()
    const t = Math.min(1, (now - t0) / ms)
    const k = ease(t)
    // Read every frame: the viewport can change size mid-glide (a phone's keyboard).
    const v = viewport()
    // Interpolate the viewport centre linearly and zoom geometrically, so a zoom
    // around the centre doesn't drift and it feels even at every scale.
    const cf = { x: from.x + v.width / 2 / from.zoom, y: from.y + v.height / 2 / from.zoom }
    const ct = { x: to.x + v.width / 2 / to.zoom, y: to.y + v.height / 2 / to.zoom }
    const zoom = from.zoom * Math.pow(to.zoom / from.zoom, k)
    const cx = cf.x + (ct.x - cf.x) * k
    const cy = cf.y + (ct.y - cf.y) * k
    setCamera({ x: cx - v.width / 2 / zoom, y: cy - v.height / 2 / zoom, zoom })
    if (t < 1) anim = requestAnimationFrame(step)
    else finish()
  }
  anim = requestAnimationFrame(step)
}

/** Brighter grid dots around whatever is being dragged or resized, so the snap points are easy to see. */
function GridGlow() {
  const rect = createMemo(() => {
    const ids = [...draggingIds(), ...(resizingId() ? [resizingId()!] : [])]
    const rects = ids.map((id) => rectOf(id)).filter((r): r is Rect => !!r)
    const u = union(rects)
    if (!u) return null
    const pad = GRID * 4
    // Align the box to the grid so its dot pattern sits exactly on the board's.
    const x = Math.floor((u.x - pad) / GRID) * GRID
    const y = Math.floor((u.y - pad) / GRID) * GRID
    return { x, y, w: Math.ceil((u.w + pad * 2) / GRID) * GRID, h: Math.ceil((u.h + pad * 2) / GRID) * GRID }
  })
  return (
    <Show when={rect()}>
      <div
        class="grid-glow"
        data-testid="grid-glow"
        style={{
          left: `${rect()!.x - GRID / 2}px`,
          top: `${rect()!.y - GRID / 2}px`,
          width: `${rect()!.w + GRID}px`,
          height: `${rect()!.h + GRID}px`,
          '--grid': `${GRID}px`,
        }}
      />
    </Show>
  )
}
