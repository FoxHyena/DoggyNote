import { openChat } from '../state/chats.ts'
import type { Card } from '@doggynote/core'
import * as doc from '../state/doc.ts'
import { nudgeSelection } from '../state/position.ts'
import { burySelection, selectAll } from '../state/actions.ts'
import { moveToCard } from '../state/keyboardNav.ts'
import {
  beginEdit,
  clearSelection,
  connectMode,
  editingId,
  endEdit,
  openBoard,
  paletteOpen,
  selection,
  setConnectMode,
  setPaletteOpen,
  setTrashOpen,
  trashOpen,
} from '../state/ui.ts'
import { zoomBy, zoomTo, zoomToFit } from '../canvas/Canvas.tsx'
import { toggleSnap } from '../state/grid.ts'

const isTyping = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.('input,textarea,select,[contenteditable="true"]')

export function installShortcuts(opts: { readOnly: boolean }) {
  const onKey = (e: KeyboardEvent) => {
    // Dialog buttons and selects must never rename or bury a selected canvas card.
    if (document.querySelector('[role="dialog"], [role="alertdialog"]')) {
      if (e.key === 'Backspace' && !isTyping(e.target)) e.preventDefault()
      return
    }
    const mod = e.metaKey || e.ctrlKey
    const typing = isTyping(e.target)

    // Board controls can keep focus after closing a menu or dialog. Escape still
    // dismisses canvas state; open menus and text fields keep their keys.
    const target = e.target as Element | null
    if (e.key === 'Escape' && !typing && !e.defaultPrevented && !opts.readOnly
      && target?.closest?.('.viewport, .toolbar, .topbar, .canvas-controls, .selection-bar, .mobile-dock')
      && !target.closest('.menu, [role="menu"]')) {
      e.preventDefault()
      if (editingId()) endEdit()
      else if (connectMode()) setConnectMode(null)
      else if (trashOpen()) setTrashOpen(false)
      else clearSelection()
      return
    }

    if (mod && e.key.toLowerCase() === 'k') return void (e.preventDefault(), setPaletteOpen(!paletteOpen()))
    if (typing || target?.closest?.('.trash, .menu, [role="menu"]')) return

    // A focused canvas owns board zoom. Other controls retain the browser's zoom.
    if (mod && target?.closest?.('.viewport') && !target.closest('button, a, [role="button"]')) {
      if (e.key === '=' || e.key === '+') return void (e.preventDefault(), zoomBy(1.25))
      if (e.key === '-' || e.key === '_') return void (e.preventDefault(), zoomBy(0.8))
      if (e.key === '0') return void (e.preventDefault(), zoomTo(1))
      if (e.key === '1') return void (e.preventDefault(), zoomToFit())
    }
    // A sticker's own keyboard target and transform ring act directly on the selected sticker.
    const deletingSticker = (e.key === 'Delete' || e.key === 'Backspace') && target?.closest?.('.sticker-layer')
    if (!mod && !deletingSticker && target?.closest?.('button, a, .topbar, .canvas-controls, .follow-banner, .selection-bar, .edit-dock, .mobile-dock')) {
      if (e.key === 'Backspace') e.preventDefault()
      return
    }
    if (mod && e.key === "'" && !opts.readOnly) return void (e.preventDefault(), toggleSnap())

    if (opts.readOnly) {
      // WebKit treats Backspace as "go back"; a viewer shouldn't lose the board to a stray key.
      if (e.key === 'Backspace') e.preventDefault()
      return
    }

    if (e.key === 'Escape') {
      if (editingId()) endEdit()
      else if (connectMode()) setConnectMode(null)
      else if (trashOpen()) setTrashOpen(false)
      else clearSelection()
      return
    }
    if (editingId()) return

    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault()
      return e.shiftKey ? doc.redo() : doc.undo()
    }
    if (mod && e.key.toLowerCase() === 'y') return void (e.preventDefault(), doc.redo())
    if (mod && e.key.toLowerCase() === 'a') return void (e.preventDefault(), selectAll())
    const ARROWS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as const
    if (!mod && e.altKey && e.key in ARROWS) {
      e.preventDefault()
      return moveToCard(ARROWS[e.key as keyof typeof ARROWS])
    }
    if (!mod && !e.altKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) && selection().size) {
      e.preventDefault()
      const step = e.shiftKey ? 10 : 1
      nudgeSelection(e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0, e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0)
      return
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (selection().size) {
        e.preventDefault()
        burySelection()
      }
      return
    }
    if (e.key === 'Enter' && selection().size === 1) {
      const id = [...selection()][0]
      const c = doc.getCard(id)
      // A mark drawn on the board has nothing to edit.
      if (c && c.type !== 'ink') {
        e.preventDefault()
        // Enter does what a double-click does: edit a card, open a board. Rename is in the bar.
        if (c.type === 'chat') openChat(c.id)
        else if (c.type === 'board') openBoard((c as Card<'board'>).content.boardId)
        else beginEdit(id)
      }
    }
  }
  window.addEventListener('keydown', onKey)
  return () => window.removeEventListener('keydown', onKey)
}
