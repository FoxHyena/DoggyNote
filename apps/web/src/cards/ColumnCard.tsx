import { Icon } from '../ui/icons.tsx'
import { For, Show, createEffect, createMemo, createSignal, on, onMount } from 'solid-js'
import { COLUMN_HEADER, type Card } from '@doggynote/core'
import * as doc from '../state/doc.ts'
import { columnCollapsed, setColumnCollapsed } from '../state/columns.ts'
import { endEdit } from '../state/ui.ts'
import { doneExpanded, foldsWatched, toggleDoneExpanded, watchedInColumn } from '../state/todos.ts'
import { columnChildren } from '../state/actions.ts'
import { CardView, type CardProps } from '../canvas/CardView.tsx'
import { dropTarget } from '../canvas/dnd.ts'
import { remeasure, setLayoutTick, setMeasuring } from '../canvas/layout.ts'

export function ColumnCard(props: CardProps<'column'>) {
  const collapsed = () => columnCollapsed(props.card)
  const title = () => typeof props.card.content?.title === 'string' ? props.card.content.title : ''
  const kids = createMemo(() => columnChildren(props.card.id))
  // The body slides shut before it unmounts, and slides open after it mounts. Board
  // measuring pauses for the slide (it otherwise re-measured every card each frame)
  // and catches up once at the end.
  const [open, setOpen] = createSignal(!collapsed())
  let body: HTMLDivElement | undefined
  let expanding = false
  const animate = () => !props.lod && !matchMedia('(prefers-reduced-motion: reduce)').matches
  const slide = (el: HTMLElement, opening: boolean) => {
    // The body's min-height and padding would hold it open at 56px and then snap
    // shut, so they slide too. The top padding holds until the very end, so the
    // cards stay put while the bottom edge sweeps over them.
    const cs = getComputedStyle(el), top = cs.paddingTop
    const full = { height: `${el.offsetHeight}px`, minHeight: '0px', paddingTop: top, paddingBottom: cs.paddingBottom, opacity: 1 }
    const edge = { height: top, minHeight: '0px', paddingTop: top, paddingBottom: '0px', opacity: 0.1 }
    const shut = { height: '0px', minHeight: '0px', paddingTop: '0px', paddingBottom: '0px', opacity: 0 }
    setMeasuring(false)
    el.classList.add('sliding')
    const frames = opening ? [shut, { ...edge, offset: 0.1 }, full] : [full, { ...edge, offset: 0.9 }, shut]
    const anim = el.animate(frames, { duration: 240, easing: 'cubic-bezier(.4,0,.2,1)' })
    const done = () => { el.classList.remove('sliding'); setMeasuring(true); remeasure(el.closest<HTMLElement>('[data-card-id]')); setLayoutTick((n) => n + 1) }
    anim.addEventListener('finish', done); anim.addEventListener('cancel', done)
    return anim
  }
  createEffect(on(collapsed, (shut) => {
    if (!shut) { expanding = !open(); setOpen(true); return }
    if (!body || !animate()) { setOpen(false); return }
    const anim = slide(body, false)
    anim.onfinish = anim.oncancel = () => { if (collapsed()) setOpen(false) }
  }, { defer: true }))
  const drop = () => {
    const d = dropTarget()
    return d?.columnId === props.card.id ? d.index : -1
  }

  return (
    <div class="column" style={{ '--column-header': `${COLUMN_HEADER}px` }} classList={{ collapsed: collapsed(), 'drop-active': drop() >= 0 }}>
      <div class="column-head">
        <button class="column-toggle" data-testid="column-toggle" data-nodrag
          aria-label={collapsed() ? 'Expand column' : 'Collapse column'} aria-expanded={!collapsed()}
          title={collapsed() ? 'Expand column' : 'Collapse column'}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => { if (!e.metaKey && !e.ctrlKey && e.key !== 'Escape') e.stopPropagation() }}
          onClick={(e) => { e.stopPropagation(); setColumnCollapsed(props.card.id, !collapsed(), props.readOnly) }}>
          <Icon name={collapsed() ? 'open' : 'chevronDown'} size={16} />
        </button>
        <div class="column-heading" data-edit-title>
        <Show
          when={props.editing}
          fallback={
            <div class="column-title" data-testid="column-title" title={title() || 'Column'}>
              {title() || 'Column'}
            </div>
          }
        >
          <input
            ref={(el) => onMount(() => el.focus())}
            class="column-title-input"
            data-testid="column-title-input"
            placeholder="Column"
            value={title()}
            onInput={(e) => doc.transient(props.card.id, { content: { title: e.currentTarget.value } } as Partial<Card>)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === 'Escape') {
                e.preventDefault()
                endEdit()
              }
            }}
          />
        </Show>
        <div class="column-meta" title={collapsed() ? 'Live cards in this column. Dashed connections lead to hidden cards.' : 'Live cards in this column'}>
          {kids().length} card{kids().length === 1 ? '' : 's'}
        </div>
        </div>
      </div>
      <Show when={open()}>
      <div class="column-body" data-testid="column-body" ref={(el) => { body = el; onMount(() => { if (expanding && animate()) slide(el, true); expanding = false }) }}>
        <For each={kids()}>
          {(k, i) => (
            <>
              <Show when={drop() === i()}>
                <div class="drop-line" data-testid="drop-line" />
              </Show>
              <Show when={!foldsWatched(k)}>
                <CardView card={k} lod={props.lod} readOnly={props.readOnly} inColumn />
              </Show>
            </>
          )}
        </For>
        <Show when={drop() === kids().length}>
          <div class="drop-line" data-testid="drop-line" />
        </Show>
        <Show when={!kids().length && drop() < 0}>
          <div class="column-empty">Drag cards here</div>
        </Show>
        <Show when={watchedInColumn(props.card) > 0}>
          <button class="column-watched-toggle" data-nodrag data-testid="column-watched-toggle"
            aria-expanded={doneExpanded(props.card.id)}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); toggleDoneExpanded(props.card.id) }}>
            <Icon name="check" size={12} />
            {watchedInColumn(props.card)} watched
            <Icon name="chevronDown" class="column-watched-chevron" size={10} />
          </button>
        </Show>
      </div>
      </Show>
    </div>
  )
}
