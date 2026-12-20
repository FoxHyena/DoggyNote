import { Show, createMemo, createSignal, onMount } from 'solid-js'
import { boardConvention, type Card, type Id } from '@doggynote/core'
import { COPY, boardDisplayTitle, cardColorVars } from '@doggynote/theme'
import * as doc from '../state/doc.ts'
import { refreshConvention } from '../state/conventions.ts'
import { endEdit, onEndEdit } from '../state/ui.ts'
import { BoardIconSvg } from '../ui/icons.tsx'
import type { CardProps } from '../canvas/CardView.tsx'

export const UNTITLED_BOARD = 'Untitled board'

onEndEdit((id) => {
  const c = doc.getCard(id) as Card<'board'> | undefined
  if (c?.type !== 'board') return
  const b = doc.getBoard(c.content.boardId)
  if (b && !b.title.trim()) doc.transient(b.id, { title: UNTITLED_BOARD })
})

/** "15 boards, 3 cards", counting only direct children like Milanote does. */
export function boardCounts(boardId: Id): string {
  let boards = 0
  let cards = 0
  for (const c of doc.cardsOn(boardId)) {
    if (c.type === 'board') boards++
    else cards++
  }
  const parts: string[] = []
  if (boards) parts.push(`${boards} board${boards === 1 ? '' : 's'}`)
  if (cards || !boards) parts.push(`${cards} card${cards === 1 ? '' : 's'}`)
  return parts.join(', ')
}

export function BoardCard(props: CardProps<'board'>) {
  const board = () => doc.getBoard(props.card.content.boardId)
  const counts = createMemo(() => boardCounts(props.card.content.boardId))
  // A convention board's tile also shows the edition's details from cons.fyi.
  const convention = createMemo(() => boardConvention(props.card.content))
  const [fetching, setFetching] = createSignal(false)
  const [status, setStatus] = createSignal('')
  const [detailsAvailable, setDetailsAvailable] = createSignal(true)
  async function refresh() {
    setFetching(true)
    try { setStatus(await refreshConvention(props.card.id) ? '' : 'No details on cons.fyi right now.') }
    catch { setStatus('Refresh unavailable. Try again later.') }
    finally { setFetching(false) }
  }
  let input!: HTMLInputElement

  onMount(() => {
    if (props.editing) input?.focus()
    if (props.readOnly || !convention() || convention()!.edition) return
    // Made from a bare link, or cons.fyi was unreachable: fetch the details now.
    setFetching(true)
    refreshConvention(props.card.id).then(setDetailsAvailable, () => setStatus('Couldn’t fetch the details.')).finally(() => setFetching(false))
  })

  return (
    <div class="board-card" classList={{ 'convention-board': !!convention() }} data-open-board={props.card.content.boardId} title={props.readOnly ? 'Open board' : 'Double-click to open'}>
      <div class="board-tile" style={{ '--tile-bg': cardColorVars(board()?.color, 'gold').bg, '--tile-fg': cardColorVars(board()?.color, 'gold').text }}>
        <BoardIconSvg icon={board()?.icon ?? 'paw'} size={30} />
      </div>
      <Show
        when={props.editing}
        fallback={
          <Show when={props.readOnly} fallback={<div class="board-title" data-testid="board-title">{boardDisplayTitle(board(), UNTITLED_BOARD)}</div>}>
            <a class="board-title" data-testid="board-title" data-nodrag href={`#/b/${encodeURIComponent(props.card.content.boardId)}`}>{boardDisplayTitle(board(), UNTITLED_BOARD)}</a>
          </Show>
        }
      >
        <input
          ref={(el) => {
            input = el
            // On mount, still inside the tap: iOS only raises the keyboard then.
            onMount(() => el.focus())
          }}
          class="board-title-input"
          data-testid="board-title-input"
          placeholder="Board name"
          value={boardDisplayTitle(board(), '')}
          onInput={(e) => doc.transient(props.card.content.boardId, { title: e.currentTarget.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === 'Escape') {
              e.preventDefault()
              endEdit()
            }
          }}
        />
      </Show>
      <Show when={!props.lod}>
        <div class="board-meta">{counts()}</div>
      </Show>
      <Show when={!props.lod && convention()}>{con => <ConventionDetails
        convention={con()} name={boardDisplayTitle(board(), '')} readOnly={props.readOnly}
        fetching={fetching()} status={status()} canRefresh={detailsAvailable()} onRefresh={() => void refresh()}
      />}</Show>
    </div>
  )
}

type Convention = NonNullable<ReturnType<typeof boardConvention>>

/** Dates, venue and links for a convention board, as last seen on cons.fyi. */
function ConventionDetails(props: { convention: Convention; name: string; readOnly: boolean; fetching: boolean; status: string; canRefresh: boolean; onRefresh: () => void }) {
  const event = () => props.convention.edition
  return (
    <div class="convention-details" data-testid="convention-details">
      <Show when={event()} fallback={<div class="convention-pending" role="status">{props.fetching ? COPY.loading : props.status}</div>}>
        {e => <>
          {/* Renamed boards still say which convention they're for. */}
          <Show when={e().name !== props.name}><div class="convention-name">{e().name}</div></Show>
          <div class="convention-dates" data-testid="convention-dates">{e().startDate}{e().endDate !== e().startDate && ` – ${e().endDate}`}</div>
          <Show when={e().canceled}><strong class="convention-canceled">Canceled</strong></Show>
          <Show when={e().venue || e().address}><div class="convention-venue">{[e().venue, e().address].filter(Boolean).join(' · ')}</div></Show>
        </>}
      </Show>
      <div class="convention-links">
        <Show when={event()?.officialUrl}>{url => <a href={url()} target="_blank" rel="noopener noreferrer" data-nodrag>Organizer website</a>}</Show>
        <a href={props.convention.url} target="_blank" rel="noopener noreferrer" data-nodrag>cons.fyi</a>
      </div>
      <Show when={event() && props.convention.checkedAt !== undefined}><small class="convention-checked">Checked {new Date(props.convention.checkedAt!).toLocaleDateString()}</small></Show>
      <Show when={!props.readOnly && props.canRefresh}><div class="convention-actions">
        <button class="bar-btn" data-nodrag disabled={props.fetching} onClick={props.onRefresh}>Refresh details</button>
        <Show when={event() && props.status}><small role="status">{props.status}</small></Show>
      </div></Show>
    </div>
  )
}
