import { For, Index, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from 'solid-js'
import { calendarDay, removedTaskFields, taskField, taskPlan, type TaskPlan, doneLabel, newId, sameOrder, settleItems, toggleItem, type Card, type Id, type TodoItem } from '@doggynote/core'
import { COPY } from '@doggynote/theme'
import * as doc from '../state/doc.ts'
import { editFields, editIsNewCard, endEdit, onEndEdit } from '../state/ui.ts'
import { takeEditCaret } from '../canvas/Canvas.tsx'
import { BoardIconSvg, Icon } from '../ui/icons.tsx'
import type { CardProps } from '../canvas/CardView.tsx'
import { invalidateMountedLayout } from '../canvas/layout.ts'
import { connectPreview } from '../canvas/dnd.ts'
import { connectMode, isSelected } from '../state/ui.ts'
import { clock, noteTick, postponeSettle, recentlyTicked, scheduleSettle, sortsDone } from '../state/todos.ts'

type Content = Card<'todo'>['content']

onEndEdit((id) => {
  const c = doc.getCard(id) as Card<'todo'> | undefined
  if (c?.type !== 'todo') return
  const kept = c.content.items.filter((i) => i.text.trim())
  if (editIsNewCard() && !kept.length && !c.content.title.trim()) return doc.discardNew(id)
  // Drop blank rows left over from typing, and let tasks ticked while editing
  // settle now that rows no longer hold an editor (folds into the edit's commit).
  const items = sortsDone(c) ? settleItems(kept) : kept
  if (items.length !== c.content.items.length || items.some((i, n) => i !== c.content.items[n])) {
    editFields(id, { content: { ...c.content, items }, ...removedTaskFields(c, items) } as Partial<Card>)
  }
})

const [cheer, setCheer] = createSignal<string | null>(null)
/** Lists whose folded done tasks are open on this device (not synced). */
const [expanded, setExpanded] = createSignal(new Set<Id>())
const toggleExpanded = (id: Id) => setExpanded((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n })
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')

/** Rows glide to their new place when the order changes (FLIP on the rows only). */
function glide(list: () => HTMLElement | undefined, order: () => string) {
  let last = new Map<string, number>()
  const measure = () => {
    const m = new Map<string, number>()
    list()?.querySelectorAll<HTMLElement>('[data-item-id]').forEach((el) => m.set(el.dataset.itemId!, el.offsetTop))
    return m
  }
  onMount(() => (last = measure()))
  let lastEl: HTMLElement | undefined
  onMount(() => (lastEl = list()))
  createEffect(on(order, () => {
    const now = measure()
    // A new list (back from editing) has nothing to glide from: just remember it.
    const same = list() === lastEl
    lastEl = list()
    if (same && !reducedMotion.matches) {
      let moved = false
      list()?.querySelectorAll<HTMLElement>('[data-item-id]').forEach((el) => {
        const was = last.get(el.dataset.itemId!)
        const dy = was === undefined ? 0 : was - now.get(el.dataset.itemId!)!
        if (Math.abs(dy) > 1) {
          moved = true
          el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' })
        }
      })
      // While rows slide, and for a reaction time after, a tap aimed at the old spot
      // would land on another task.
      const el = list()
      if (el && moved) el.dataset.glideUntil = String(Date.now() + 600)
    }
    last = now
  }, { defer: true }))
}

const dayFormatter = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const rowResize = new ResizeObserver(invalidateMountedLayout)
function PlanSummary(props: { card: Card<'todo'>; item: TodoItem }) {
  const plan = () => taskPlan(props.card, props.item.id)
  const day = (value: string) => dayFormatter.format(new Date(value + 'T00:00:00Z'))
  const overdue = () => {
    const date = new Date(clock())
    const today = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
    return !props.item.done && !!plan().due && plan().due! < today
  }
  return <Show when={plan().flagged || plan().due || plan().scheduled}><span class="task-plan-summary">
    <Show when={plan().flagged}><strong>Flagged</strong></Show>
    <Show when={plan().scheduled}>{value => <span>Scheduled {day(value())}</span>}</Show>
    <Show when={plan().due}>{value => <span classList={{ overdue: overdue() }}>{overdue() ? 'Overdue' : 'Due'} {day(value())}</span>}</Show>
  </span></Show>
}

export function TodoCard(props: CardProps<'todo'>) {
  const id = props.card.id
  const content = () => props.card.content
  const setContent = (next: Content) => doc.transient(id, { content: next } as Partial<Card>)
  const done = () => content().items.filter((i) => i.done).length
  const folded = () => !!content().hideDone && done() > 0 && !expanded().has(id)
  // A list that arrives out of order (synced, from an agent, older lists) is
  // tidied once when shown, if sorting is on: not an undo step.
  onMount(() => {
    const items = content().items
    if (props.readOnly || props.editing || !sortsDone(props.card)) return
    const settled = settleItems(items)
    if (!sameOrder(items, settled)) doc.silent({ [id]: { content: { ...content(), items: settled } } as Partial<Card> })
  })
  const shown = () => (folded() ? content().items.filter((i) => !i.done || recentlyTicked(id, i.id)) : content().items)
  const hasRowLinks = createMemo(() => doc.connectionsOn(props.card.boardId).some(c =>
    (c.from === id && c.fromItemId) || (c.to === id && c.toItemId)))
  // Two rows can exchange heights without resizing the checklist itself.
  const observeRow = (el: HTMLLIElement) => createEffect(() => {
    if (!hasRowLinks()) return
    rowResize.observe(el)
    onCleanup(() => rowResize.unobserve(el))
  })
  let list: HTMLUListElement | undefined
  createEffect(on(() => [props.editing, shown().map(i => i.id).join(',')], invalidateMountedLayout))
  glide(() => list, () => shown().map((i) => i.id).join())

  function toggle(item: TodoItem) {
    // Ignore taps while the rows are still sliding into their new order.
    if (!props.editing && Number(list?.dataset.glideUntil ?? 0) > Date.now()) return
    const items = toggleItem(content().items, item.id, Date.now())
    const next = { ...content(), items }
    if (props.editing) setContent(next)
    else {
      doc.update({ [id]: { content: next } as Partial<Card> })
      if (sortsDone(props.card)) {
        if (!item.done) noteTick(id, item.id)
        scheduleSettle(id)
      }
    }
    if (!item.done && items.length > 0 && items.every((i) => i.done)) {
      setCheer(id)
      setTimeout(() => setCheer((c) => (c === id ? null : c)), 1600)
    }
  }

  return (
    <Show when={!props.lod} fallback={<div class="lod-box" style={{ height: `${Math.max(24, props.card.h - 24)}px` }} />}>
      <div class="todo" onPointerDown={() => postponeSettle(id)}>
        <Show
          when={props.editing}
          fallback={
            <>
              <Show when={content().title}>
                <div class="todo-title">{content().title}</div>
              </Show>
              <ul class="todo-list" ref={list}>
                <For each={shown()}>
                  {(item) => (
                    <li ref={observeRow} class="todo-item" classList={{ done: item.done, 'row-target': connectPreview()?.target?.id === id && connectPreview()?.target?.itemId === item.id }} data-item-id={item.id} data-row-id={item.id} tabIndex={connectMode() ? 0 : undefined} aria-label={connectMode() ? `Connect to ${item.text || 'task'}` : undefined}>
                      <input
                        type="checkbox"
                        class="todo-check"
                        data-nodrag
                        disabled={props.readOnly || !!connectMode()}
                        checked={item.done}
                        aria-label={item.text || 'task'}
                        onChange={() => toggle(item)}
                      />
                      <span class="todo-text">
                        {item.text}
                        <PlanSummary card={props.card} item={item} />
                        <Show when={item.done && item.doneAt}>
                          <span class="todo-done-at" data-testid="todo-done-at">
                            {' '}done {doneLabel(item.doneAt!, clock())}
                          </span>
                        </Show>
                      </span>
                      <Show when={!props.readOnly && isSelected(id) && !connectMode()}>
                        <span class="task-connector" data-connect-handle="right" aria-hidden="true" />
                      </Show>
                    </li>
                  )}
                </For>
                <Show when={content().hideDone && done() > 0}>
                  <li class="todo-done-row">
                    <button class="todo-done-toggle" data-nodrag data-testid="todo-done-toggle" aria-expanded={!folded()} onClick={() => toggleExpanded(id)}>
                      <Icon name="check" size={12} />
                      {done()} done
                      <Icon name="chevronDown" class="todo-done-chevron" size={10} />
                    </button>
                  </li>
                </Show>
              </ul>
              <Show when={content().items.length > 1 && !content().hideDone}>
                <div class="todo-progress">
                  {done()}/{content().items.length} done
                </div>
              </Show>
            </>
          }
        >
          <TodoEditor card={props.card} setContent={setContent} toggle={toggle} observeRow={observeRow} />
        </Show>
        <Show when={cheer() === id}>
          <div class="cheer" data-testid="cheer" aria-live="polite">
            <span class="cheer-paws" aria-hidden="true"><BoardIconSvg icon="paw" size={16} /> <BoardIconSvg icon="paw" size={20} /> <BoardIconSvg icon="paw" size={16} /></span>
            {COPY.allDone}
          </div>
        </Show>
      </div>
    </Show>
  )
}

function autosize(el: HTMLTextAreaElement) {
  el.style.height = '0px'
  el.style.height = `${el.scrollHeight}px`
}

function TodoEditor(props: { card: Card<'todo'>; setContent: (c: Content) => void; toggle: (i: TodoItem) => void; observeRow: (el: HTMLLIElement) => void }) {
  let root!: HTMLDivElement
  const content = () => props.card.content
  const [detailId, setDetailId] = createSignal<string | null>(null)
  function detail(id: string, key: keyof TaskPlan, value: string | boolean | null) {
    if (typeof value === 'string' && !calendarDay(value)) return
    // Save the property on its own so ending a text edit cannot resend an old date.
    doc.update({ [props.card.id]: { [taskField(id, key)]: value } })
  }

  const focusItem = (itemId: string, atEnd = true) =>
    queueMicrotask(() => {
      const el = root.querySelector<HTMLTextAreaElement>(`[data-item-id="${itemId}"]`)
      if (!el) return
      el.focus()
      if (atEnd) el.setSelectionRange(el.value.length, el.value.length)
    })

  onMount(() => {
    root.querySelectorAll('textarea').forEach((t) => autosize(t as HTMLTextAreaElement))
    const caret = takeEditCaret()
    const hit = caret && document.elementFromPoint(caret.x, caret.y)
    const target = hit && root.contains(hit) ? (hit.closest('textarea,input') as HTMLElement | null) : null
    if (target) return target.focus()
    const allBlank = content().items.every((i) => !i.text)
    const blank = content().items.find((i) => !i.text)
    // A brand-new list starts at its title; Enter moves to the first task.
    if (allBlank && !content().title) root.querySelector<HTMLInputElement>('.todo-title-input')?.focus()
    else if (blank) focusItem(blank.id)
    else focusItem(content().items[content().items.length - 1]?.id ?? '')
  })

  function setItem(itemId: string, text: string) {
    // A done task cleared of its text is a fresh blank task, not a ticked, struck-through placeholder.
    props.setContent({ ...content(), items: content().items.map((i) => (i.id !== itemId ? i : i.done && !text.trim() ? { ...i, text, done: false, doneAt: null } : { ...i, text })) })
  }

  function insertAfter(itemId: string | null) {
    const item = { id: newId(), text: '', done: false }
    const items = [...content().items]
    const at = itemId ? items.findIndex((i) => i.id === itemId) + 1 : items.length
    items.splice(at, 0, item)
    props.setContent({ ...content(), items })
    focusItem(item.id)
  }

  function remove(itemId: string) {
    const items = content().items
    const idx = items.findIndex((i) => i.id === itemId)
    const kept = items.filter((i) => i.id !== itemId)
    editFields(props.card.id, { content: { ...content(), items: kept }, ...removedTaskFields(props.card, kept) } as Partial<Card>)
    const prev = items[idx - 1]
    if (prev) focusItem(prev.id)
  }

  /** ⌥↑ / ⌥↓ moves a task. */
  function move(itemId: string, by: -1 | 1) {
    const items = [...content().items]
    const i = items.findIndex((x) => x.id === itemId)
    const j = i + by
    if (i < 0 || j < 0 || j >= items.length) return
    ;[items[i], items[j]] = [items[j], items[i]]
    props.setContent({ ...content(), items })
    focusItem(itemId)
  }

  function onKey(e: KeyboardEvent, item: TodoItem) {
    const el = e.currentTarget as HTMLTextAreaElement
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      move(item.id, e.key === 'ArrowUp' ? -1 : 1)
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      insertAfter(item.id)
    } else if (e.key === 'Backspace' && el.value === '' && content().items.length > 1) {
      e.preventDefault()
      remove(item.id)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      endEdit()
    } else if (e.key === 'ArrowUp' && el.selectionStart === 0) {
      const items = content().items
      const prev = items[items.findIndex((i) => i.id === item.id) - 1]
      if (prev) {
        e.preventDefault()
        focusItem(prev.id)
      }
    } else if (e.key === 'ArrowDown' && el.selectionEnd === el.value.length) {
      const items = content().items
      const next = items[items.findIndex((i) => i.id === item.id) + 1]
      if (next) {
        e.preventDefault()
        focusItem(next.id)
      }
    }
  }

  return (
    <div
      ref={root}
      class="todo-editing"
      onFocusIn={e => { if (e.target.matches('.todo-title-input, .todo-input')) setDetailId(null) }}
      // Escape leaves editing from anywhere in the list, including a checkbox Chrome focused on click.
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.preventDefault()
          endEdit()
        }
      }}
    >
      <input
        class="todo-title-input"
        data-testid="todo-title"
        placeholder="To-do list"
        value={content().title}
        onInput={(e) => props.setContent({ ...content(), title: e.currentTarget.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === 'ArrowDown') {
            e.preventDefault()
            const first = content().items[0]
            if (first) focusItem(first.id)
            else insertAfter(null)
          } else if (e.key === 'Escape') endEdit()
        }}
      />
      <ul class="todo-list">
        {/* Index, not For: rows keep their textarea (and focus) while the item objects are replaced on each keystroke. */}
        <Index each={content().items}>
          {(item) => (
            <li ref={props.observeRow} class="todo-item todo-edit-row" classList={{ done: item().done }} data-row-id={item().id}>
              <input type="checkbox" class="todo-check" checked={item().done} aria-label={item().text || 'task'} onChange={() => props.toggle(item())} />
              <textarea
                class="todo-input"
                data-item-id={item().id}
                data-testid="todo-item-input"
                rows={1}
                placeholder="Add a task…"
                title="Enter: new task · ⌥↑/⌥↓: move"
                value={item().text}
                onInput={(e) => {
                  autosize(e.currentTarget)
                  setItem(item().id, e.currentTarget.value)
                }}
                onKeyDown={(e) => onKey(e, item())}
              />
              <button type="button" class="task-details-toggle icon-btn" aria-label={`Task details for ${item().text || 'new task'}`} aria-expanded={detailId() === item().id} onClick={() => setDetailId(detailId() === item().id ? null : item().id)}><Icon name="more" size={16} /></button>
              <Show when={detailId() === item().id}>
                <div class="task-details">
                  <label>Schedule<input type="date" value={taskPlan(props.card, item().id).scheduled ?? ''} onChange={e => detail(item().id, 'scheduled', e.currentTarget.value || null)} /></label>
                  <label>Due<input type="date" value={taskPlan(props.card, item().id).due ?? ''} onChange={e => detail(item().id, 'due', e.currentTarget.value || null)} /></label>
                  <label><input type="checkbox" checked={!!taskPlan(props.card, item().id).flagged} onChange={e => detail(item().id, 'flagged', e.currentTarget.checked || null)} /> Flag</label>
                </div>
              </Show>
            </li>
          )}
        </Index>
      </ul>
      <button class="todo-add" data-testid="todo-add" onClick={() => insertAfter(null)}>
        + Add a task
      </button>
    </div>
  )
}
