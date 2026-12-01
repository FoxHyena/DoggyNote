import { SheetGrip } from './SheetGrip.tsx'
import { installCanvasPanel } from './canvasPanel.ts'
import './canvas-entry.css'
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from 'solid-js'
import { Portal } from 'solid-js/web'
import { installModalKeys } from './agentDialog.ts'
import { cardLabel, type Card, type Sticker } from '@doggynote/core'
import { COPY, boardDisplayTitle } from '@doggynote/theme'
import * as doc from '../state/doc.ts'
import { emptyTrash, restoreCard } from '../state/actions.ts'
import { purgeComments, restoreComment } from '../state/comments.ts'
import { boardId, setTrashOpen, trashOpen } from '../state/ui.ts'
import { Icon } from './icons.tsx'

/** A short label; stickers name their emoji and pack, and a malformed (synced) one gets a generic label. */
export function describeCard(c: Card | Sticker): string {
  if (c.kind !== 'sticker') return cardLabel(c, (id) => boardDisplayTitle(doc.getBoard(id), 'Board'))
  try { return `${c.content.emoji || 'Sticker'} · ${c.content.packName}` } catch { return 'Sticker' }
}

export function TrashPanel() {
  let panel: HTMLElement | undefined
  installCanvasPanel(trashOpen, () => setTrashOpen(false), () => panel, () => document.querySelector('[data-testid="tool-trash"]'))
  // Re-read whenever the document index changes (a restore, a new burial).
  const items = createMemo(() => (doc.index(), trashOpen() ? doc.trashedOn(boardId()) : []))
  const comments = createMemo(() => (doc.index(), trashOpen() ? doc.trashedCommentsOn(boardId()) : []))
  const [pending, setPending] = createSignal<{ items: Set<string>; comments: Set<string> } | null>(null)
  createEffect(on([boardId, trashOpen], () => setPending(null)))
  const closeConfirmation = () => {
    setPending(null)
    queueMicrotask(() => {
      const target = panel?.querySelector<HTMLElement>('[data-testid="empty-trash"]') ?? panel?.querySelector<HTMLElement>('.trash-head button')
      target?.focus({ preventScroll: true })
    })
  }
  return (
    <Show when={trashOpen()}>
      <aside ref={panel} class="trash" data-testid="trash-panel" aria-label={COPY.trash}><SheetGrip onDismiss={() => setTrashOpen(false)} />
        <header class="trash-head">
          <h2>{COPY.trash}</h2>
          <button class="icon-btn" title="Close" onClick={() => setTrashOpen(false)}>
            <Icon name="close" />
          </button>
        </header>
        <Show when={items().length || comments().length} fallback={<p class="trash-empty">{COPY.buriedEmpty}</p>}>
          <ul class="trash-list">
            <For each={items()}>
              {(c) => (
                <li class="trash-item" data-testid="trash-item">
                  <span class="trash-type">{c.kind === 'sticker' ? 'sticker' : c.type}</span>
                  <span class="trash-text">{describeCard(c)}</span>
                  <button class="bar-btn" data-testid="restore" title="Restore: dig it back up" onClick={() => restoreCard(c.id)}>
                    <Icon size={16} name="restore" />
                    Restore
                  </button>
                </li>
              )}
            </For>
            <For each={comments()}>
              {(m) => (
                <li class="trash-item" data-testid="trash-comment">
                  <span class="trash-type">comment</span>
                  <span class="trash-text">{m.text.split('\n')[0]}</span>
                  <button class="bar-btn" data-testid="restore-comment" title="Put it back in the thread" onClick={() => restoreComment(m.id)}>
                    <Icon size={16} name="restore" />
                    Restore
                  </button>
                </li>
              )}
            </For>
          </ul>
          <button
            class="danger-btn"
            data-testid="empty-trash"
            onClick={() => setPending({ items: new Set(items().map(c => c.id)), comments: new Set(comments().map(m => m.id)) })}
          >
            <Icon name="trash" size={16} /> Empty {COPY.trash.toLowerCase()}
          </button>
        </Show>
        <Show when={pending()}>{snapshot => <Portal>
          <ConfirmEmpty itemCount={snapshot().items.size} commentCount={snapshot().comments.size} cancel={closeConfirmation} confirm={() => {
            // Newly buried items and anything restored while the prompt was open stay put.
            const cards = items().filter(c => snapshot().items.has(c.id))
            const archived = comments().filter(m => snapshot().comments.has(m.id))
            if (cards.length) emptyTrash(cards)
            if (archived.length) purgeComments(archived.map(m => m.id))
            closeConfirmation()
          }} />
        </Portal>}</Show>
      </aside>
    </Show>
  )
}

function ConfirmEmpty(props: { itemCount: number; commentCount: number; cancel: () => void; confirm: () => void }) {
  let dialog!: HTMLElement, cancelButton!: HTMLButtonElement
  const counts = () => [
    props.itemCount && `${props.itemCount} board ${props.itemCount === 1 ? 'item' : 'items'}`,
    props.commentCount && `${props.commentCount} ${props.commentCount === 1 ? 'comment' : 'comments'}`,
  ].filter(Boolean).join(' and ')
  onMount(() => {
    cancelButton.focus({ preventScroll: true })
    onCleanup(installModalKeys(dialog, props.cancel, cancelButton))
  })
  return <div class="dialog-backdrop">
    <section ref={dialog} class="dialog confirm-empty" role="alertdialog" aria-modal="true" aria-labelledby="empty-title" aria-describedby="empty-description">
      <h2 id="empty-title">Empty {COPY.trash.toLowerCase()}?</h2>
      <p id="empty-description">Delete {counts()} from this board’s {COPY.trash.toLowerCase()}.{props.commentCount ? ' Comment text will be permanently deleted.' : ''}</p>
      <div class="empty-actions">
        <button ref={cancelButton} class="bar-btn" onClick={props.cancel}>Cancel</button>
        <button class="danger-btn" onClick={props.confirm}>Empty {COPY.trash.toLowerCase()}</button>
      </div>
    </section>
  </div>
}
