import { For, Show, createMemo, createSignal, onCleanup, onMount } from 'solid-js'
import { noteMarkdown, parseMarkdown, toggleTask, type Card } from '@doggynote/core'
import * as doc from '../state/doc.ts'
import { camera, editIsNewCard, endEdit, onEndEdit, onFlushEdit } from '../state/ui.ts'
import { RichText } from '../editor/RichText.tsx'
import { cardEl } from '../canvas/layout.ts'
import { takeEditCaret } from '../canvas/Canvas.tsx'
import type { CardProps } from '../canvas/CardView.tsx'
import type { FormatCommand, NoteEditor as Editor } from '../editor/codemirror.ts'
import { touch } from '../state/device.ts'
import { noteAwareness, updateAwareness } from '../state/realtime.ts'

// Brand-new notes left empty disappear instead of littering the board.
onEndEdit((id) => {
  const c = doc.getCard(id) as Card<'note'> | undefined
  if (c?.type === 'note' && editIsNewCard() && !noteMarkdown(c).trim()) doc.discardNew(id)
})

export function NoteCard(props: CardProps<'note'>) {
  const source = () => noteMarkdown(props.card)
  const parsed = createMemo(() => parseMarkdown(source()))
  // Ticking a task in the rendered note edits its markdown line (one undo step).
  const toggle = (line: number) => { if (doc.canWriteObject(props.card)) doc.update({ [props.card.id]: { content: { md: toggleTask(source(), line) } } as Partial<Card> }) }
  return (
    <Show when={!props.lod} fallback={<div class="lod-box" style={{ height: `${Math.max(24, props.card.h - 24)}px` }} />}>
      <div class="note-body">
        <Show when={props.editing} fallback={<RichText doc={parsed()} onToggleTask={props.readOnly ? undefined : toggle} />}>
          <NoteEditor card={props.card} />
        </Show>
      </div>
    </Show>
  )
}

/** The note being edited, for formatting controls outside the card (the touch edit dock). */
export const [activeNoteEditor, setActiveNoteEditor] = createSignal<Editor | null>(null)

/** Keep the keyboard up on press. A swipe across the dock or a cancelled tap must not edit the note. */
export function formatButtonEvents(cmd: FormatCommand) {
  let press: { id: number; x: number; y: number } | null = null
  const isTap = (e: PointerEvent) => press?.id === e.pointerId && Math.hypot(e.clientX - press.x, e.clientY - press.y) <= 8
  const cancel = (e: PointerEvent) => { if (press?.id === e.pointerId) press = null }
  return {
    onPointerDown(e: PointerEvent) {
      if (e.button !== 0 || !e.isPrimary) return
      e.preventDefault()
      press = { id: e.pointerId, x: e.clientX, y: e.clientY }
    },
    onPointerMove(e: PointerEvent) { if (!isTap(e)) cancel(e) },
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onPointerUp(e: PointerEvent) {
      const button = e.currentTarget as HTMLButtonElement
      if (isTap(e) && button.contains(document.elementFromPoint(e.clientX, e.clientY))) activeNoteEditor()?.run(cmd)
      cancel(e)
    },
    // Keyboard and assistive activation dispatch click without a pointer sequence.
    onClick(e: MouseEvent) { if (e.detail === 0) activeNoteEditor()?.run(cmd) },
  }
}

/** Leave the formatting controls at the same text selection. */
export function handleFormatKey(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  e.preventDefault()
  e.stopPropagation()
  activeNoteEditor()?.view.focus()
}

export const FORMAT: { cmd: FormatCommand; label: string; title: string }[] = [
  { cmd: 'bold', label: 'B', title: 'Bold: **text** (⌘B)' },
  { cmd: 'italic', label: 'I', title: 'Italic: _text_ (⌘I)' },
  { cmd: 'strike', label: 'S', title: 'Strikethrough: ~~text~~ (⌘⇧X)' },
  { cmd: 'heading', label: 'H', title: 'Heading: ## ' },
  { cmd: 'bullets', label: '•', title: 'Bulleted list: - ' },
  { cmd: 'numbers', label: '1.', title: 'Numbered list: 1. ' },
  { cmd: 'task', label: '☐', title: 'Task: - [ ] ' },
  { cmd: 'outdent', label: '⇤', title: 'Outdent: move a list item out (⇧Tab)' },
  { cmd: 'indent', label: '⇥', title: 'Indent: nest a list item (Tab)' },
]

function NoteEditor(props: { card: Card<'note'> }) {
  let mount!: HTMLDivElement
  let editor: Editor | null = null
  let disposed = false
  let shared: ReturnType<typeof noteAwareness> | null = null
  const id = props.card.id
  const exitToCard = () => {
    endEdit()
    const target = cardEl(id) ?? document.querySelector<HTMLElement>('.viewport')
    target?.focus({ preventScroll: true })
  }
  onCleanup(onFlushEdit((active) => { if (active === id) editor?.flush() }))

  // Keys that arrive before ProseMirror has mounted land in this buffer as a
  // list of actions, replayed in order once the editor exists.
  let buffer!: HTMLTextAreaElement
  type Early = { text: string } | 'selectAll' | 'enter' | 'backspace' | 'exit' | 'indent' | 'outdent'
  const early: Early[] = []

  const onBufferKey = (e: KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey
    const act: Early | null =
      mod && e.key.toLowerCase() === 'a' ? 'selectAll' : e.key === 'Enter' ? 'enter' : e.key === 'Backspace' ? 'backspace' : e.key === 'Escape' ? 'exit' : e.key === 'Tab' ? (e.shiftKey ? 'outdent' : 'indent') : null
    if (!act) return
    e.preventDefault()
    early.push(act)
  }
  const onBufferInput = () => {
    if (buffer.value) early.push({ text: buffer.value })
    buffer.value = ''
  }

  onMount(async () => {
    // The tap, relative to the note (unscaled px): on a phone the card glides
    // into view while the editor loads, so screen coordinates go stale.
    const tap = takeEditCaret()
    const box0 = mount.getBoundingClientRect()
    const z0 = camera().zoom
    const rel = tap && { x: (tap.x - box0.left) / z0, y: (tap.y - box0.top) / z0 }
    // No page scroll: the canvas moves the card into view itself.
    buffer.focus({ preventScroll: true })
    buffer.addEventListener('keydown', onBufferKey)
    buffer.addEventListener('input', onBufferInput)
    const { createEditor } = await import('../editor/codemirror.ts')
    if (disposed) return
    const box = mount.getBoundingClientRect()
    const z = camera().zoom
    const text = doc.noteDoc(id).getText('markdown')
    shared = noteAwareness(id)
    const undoManager = doc.noteUndo(id)
    undoManager.stopCapturing()
    editor = createEditor(mount, text.toString(), {
      shared: { text, awareness: shared.awareness, undoManager },
      onComposition: (active) => { doc.setNoteComposing(id, active); if (!active) updateAwareness() },
      placeAt: rel ? { x: box.left + rel.x * z, y: box.top + rel.y * z } : undefined,
      onChange: () => {}, // yCollab writes through the document's durable update listener.
      onExit: exitToCard,
      onFormat: () => {
        const bar = touch() ? document.querySelector('.edit-dock-tools') : cardEl(id)?.querySelector('.format-bar')
        bar?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true })
      },
    })
    setActiveNoteEditor(editor)
    buffer.remove()
    let exit = false
    for (const a of early) {
      if (a === 'exit') exit = true
      else if (a === 'selectAll') editor.selectAll()
      else if (a === 'enter') editor.typeText('\n')
      else if (a === 'backspace') editor.backspace()
      else if (a === 'indent' || a === 'outdent') editor.run(a)
      else editor.typeText(a.text)
    }
    if (exit) exitToCard()
  })
  onCleanup(() => {
    disposed = true
    if (activeNoteEditor() === editor) setActiveNoteEditor(null)
    editor?.destroy()
    doc.finishNoteEdit(id)
    shared?.dispose()
  })

  return (
    <>
      <Show when={!touch()}>
      <div class="format-bar" role="toolbar" aria-label="Formatting" onKeyDown={handleFormatKey} data-nodrag data-testid="format-bar">
        <For each={FORMAT}>
          {(f) => (
            <button
              class={`fmt fmt-${f.cmd}`}
              data-testid={`fmt-${f.cmd}`}
              title={f.title}
              aria-label={f.title.split(':')[0]}
              {...formatButtonEvents(f.cmd)}
            >
              {f.label}
            </button>
          )}
        </For>
      </div>
      </Show>
      <textarea ref={buffer} class="pm-buffer" aria-hidden="true" tabindex="-1" />
      <div ref={mount} class="note-editor" />
    </>
  )
}
