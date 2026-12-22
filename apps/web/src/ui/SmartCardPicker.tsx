import { For, Show, createEffect, createSignal, onCleanup, onMount } from 'solid-js'
import { conventionId, isAlive, smartSources, type CardType, type ConventionEdition } from '@doggynote/core'
import { currentColumnSlot, createCard, type Placement } from '../state/actions.ts'
import * as doc from '../state/doc.ts'
import { columnCollapsed, hiddenByColumn } from '../state/columns.ts'
import { isPositionLocked } from '../state/position.ts'
import { showToast } from '../state/toast.ts'
import { boardId } from '../state/ui.ts'
import { loadPublished, runnable, type PublishedExtension } from '../state/extensionFrames.ts'
import { addConvention, searchConventions } from '../state/conventions.ts'
import { installModalKeys } from './agentDialog.ts'
import { Icon } from './icons.tsx'

const [target, setTarget] = createSignal<{ board: string; place: Placement } | null>(null)
export const chooseSmartCard = (place: Placement) => setTarget({ board: boardId(), place })

export function SmartCardPicker() {
  createEffect(() => { if (target() && target()!.board !== boardId()) setTarget(null) })
  onCleanup(() => setTarget(null))
  return <Show when={target()} keyed>{where => <Picker place={where.place} />}</Show>
}

function Picker(props: { place: Placement }) {
  let panel!: HTMLElement, closeButton!: HTMLButtonElement
  const launcher = document.activeElement as HTMLElement | null
  let input!: HTMLInputElement
  const [conventions, setConventions] = createSignal(false)
  const [query, setQuery] = createSignal('')
  const [enabled, setEnabled] = createSignal(false)
  const [checkedAt, setCheckedAt] = createSignal<number>()
  const [results, setResults] = createSignal<ConventionEdition[]>([])
  const [message, setMessage] = createSignal('')
  const id = () => conventionId(query().trim())
  const cancel = () => {
    setTarget(null)
    const fallback = document.querySelector<HTMLElement>('[data-testid="dock-add"], [data-testid="tool-smart"]')
    ;(launcher?.isConnected && launcher !== document.body ? launcher : fallback)?.focus({ preventScroll: true })
  }
  onMount(() => {
    closeButton.focus({ preventScroll: true })
    loadPublished().catch(() => {}) // Whatever was there before still works.
    onCleanup(installModalKeys(panel, cancel, closeButton))
  })
  createEffect(() => {
    if (!conventions()) return
    const q = query().trim()
    setResults([]); setMessage('')
    if (id()) return
    const abort = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const r = await searchConventions(q, abort.signal)
        if (abort.signal.aborted) return
        setEnabled(r.enabled); setCheckedAt(r.checkedAt); setResults(r.results)
        if (r.enabled && q.length >= 2 && !r.results.length) setMessage('No matching conventions.')
      } catch { if (!abort.signal.aborted) setMessage('Search is unavailable. Paste an edition link to add it.') }
    }, q ? 200 : 0)
    onCleanup(() => { clearTimeout(timer); abort.abort() })
  })
  function commitCard(type: 'movie' | 'convention' | 'extension', editionId?: string, event?: ConventionEdition, extension?: PublishedExtension) {
    const place = props.place
    const inColumn = 'columnId' in place
    const containerId = inColumn ? place.columnId : place.areaId
    if (containerId) {
      const container = doc.getCard(containerId)
      if (!container || !isAlive(container) || container.boardId !== boardId() || container.type !== (inColumn ? 'column' : 'area') ||
          !doc.canWriteObject(container) || isPositionLocked(containerId) || columnCollapsed(container) || hiddenByColumn(containerId)) {
        cancel()
        showToast('That spot is no longer available. Choose a new spot for your card.')
        return
      }
    }
    const destination = inColumn ? currentColumnSlot(place) : place
    setTarget(null)
    if (type === 'movie') createCard('movie', destination)
    else if (extension) createCard('extension' as CardType, destination, { content: { extension: extension.id, summary: extension.name, height: extension.height }, edit: false, extra: { w: 320, h: extension.height } })
    // A convention gets a board of its own (a link card in an Inbox); the tile shows the details from cons.fyi.
    else if (editionId) addConvention(destination, editionId, event, checkedAt())
  }
  return <div class="dialog-backdrop" onPointerDown={e => { if (e.target === e.currentTarget) cancel() }}><section ref={panel} class="dialog smart-picker" role="dialog" aria-modal="true" aria-labelledby="smart-card-title" onKeyDown={e => e.stopPropagation()}>
    <div class="dialog-head"><h2 id="smart-card-title">{conventions() ? 'Conventions' : 'Smart card'}</h2><button ref={closeButton} class="icon-btn" aria-label="Close" onClick={cancel}><Icon name="close" /></button></div>
    <div class="smart-picker-body"><Show when={conventions()} fallback={
      <>
      <For each={smartSources}>{source => <button class="menu-item" onClick={() => {
        if (source.id === 'movie') commitCard('movie')
        else { setConventions(true); input.focus() }
      }}><Icon name={source.id === 'movie' ? 'film' : 'typeDate'} size={18} />{source.name}</button>}</For>
      <For each={runnable()}>{e => <button class="menu-item" data-testid={`add-extension-${e.id}`} onClick={() => commitCard('extension', undefined, undefined, e)}><Icon name="cards" size={18} />{e.name}</button>}</For>
      </>
    }>
      <form onSubmit={e => { e.preventDefault(); if (id()) commitCard('convention', id()!) }}>
        <label for="con-edition">{enabled() ? 'Search or paste an edition link' : 'Paste a cons.fyi edition link'}</label>
        <input ref={input} id="con-edition" type="text" value={query()} onInput={e => setQuery(e.currentTarget.value)} />
        <Show when={id()}><button class="primary-btn" type="submit">Add convention</button></Show>
      </form>
      <For each={results()}>{event => <button class="menu-item" onClick={() => commitCard('convention', event.id, event)}>{event.name} · {event.startDate}</button>}</For>
      <Show when={message()}><p role="status">{message()}</p></Show>
      <a href="https://cons.fyi/" rel="noopener noreferrer" target="_blank">Browse cons.fyi</a>
    </Show></div>
  </section></div>
}
