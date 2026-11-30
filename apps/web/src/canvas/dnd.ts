import { createSignal } from 'solid-js'
import type { Id, Side, Vec } from '@doggynote/core'

/** Column insertion point while dragging cards over a column. */
export const [dropTarget, setDropTarget] = createSignal<{ columnId: Id; index: number } | null>(null)
/** Line being drawn from a card's connect handle; `target` is the card + side it has snapped to. */
export type ConnectPreview = { from: Id; fromItemId?: Id; fromSide: Side; to: Vec; target: { id: Id; itemId?: Id; side: Side } | null }
export const [connectPreview, setConnectPreview] = createSignal<ConnectPreview | null>(null)
export const [draggingIds, setDraggingIds] = createSignal<ReadonlySet<Id>>(new Set())
export const [resizingId, setResizingId] = createSignal<Id | null>(null)
/** A board tile accepting the current item gesture, independent of column insertion. */
export const [boardDropTarget, setBoardDropTarget] = createSignal<{ cardId: Id; boardId: Id; count: number } | null>(null)
