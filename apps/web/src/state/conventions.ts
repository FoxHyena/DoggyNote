import {
  boardConvention, conventionBoardContent, conventionContent, conventionId, editionTitle, readEdition,
  type Board, type Card, type ConventionEdition, type Id, type Obj,
} from '@doggynote/core'
import { createSignal } from 'solid-js'
import { ApiError, api } from './api.ts'
import { showToast } from './toast.ts'
import { createCard, type Placement } from './actions.ts'
import * as doc from './doc.ts'
import { isToybox } from './toybox.ts'
import { boardId } from './ui.ts'

export const searchConventions = (q: string, signal: AbortSignal) =>
  api<{ enabled: boolean; checkedAt?: number; results: ConventionEdition[] }>(`/api/conventions?q=${encodeURIComponent(q)}`, { signal })

/** Wide enough for dates, venue and links under the title. */
export const CONVENTION_BOARD_WIDTH = 260
const BOARD_TITLE_MAX = 200

/**
 * A convention becomes a board of its own, nested under this one, with a tile that
 * shows what cons.fyi knows about it. One step, so one undo removes both. Without
 * details (a pasted link, or cons.fyi unreachable) the board takes the id-derived
 * title and the tile fetches the details once it's on screen.
 *
 * In an Inbox it stays a link card, as quick capture saves it: Inbox items are there
 * to be sorted onto boards, and a board made inside an Inbox can't be moved out.
 */
export function addConvention(place: Placement, id: string, edition?: ConventionEdition, checkedAt?: number, onBoard?: Id): Id {
  if (isToybox(onBoard ?? boardId())) return createCard('link', place, { content: conventionContent(id, edition, checkedAt), edit: false, boardId: onBoard })
  const card = createCard('board', place, {
    edit: false, boardId: onBoard, extra: { w: CONVENTION_BOARD_WIDTH },
    board: { title: editionTitle(id, edition).slice(0, BOARD_TITLE_MAX), content: board => conventionBoardContent(board, id, edition, checkedAt) },
  })
  // Without details the tile refreshes itself on screen, and that fetches the icon too.
  if (edition?.officialUrl) void fetchConventionLogo(card)
  return card
}

const logos = new Map<Id, Promise<void>>()
/**
 * The organizer's icon for a convention tile, copied to our storage by the Worker.
 * Saved without an undo step, like refreshed details. Best effort: no icon keeps the paw.
 */
export function fetchConventionLogo(cardId: Id): Promise<void> {
  const card = doc.getCard(cardId) as Card<'board'> | undefined
  const con = card?.type === 'board' ? boardConvention(card.content) : null
  if (!con || card!.content.assetId || doc.isReadOnly() || !doc.canWriteObject(card)) return Promise.resolve()
  const running = logos.get(cardId)
  if (running) return running
  const work = api<{ assetId: string | null }>(`/api/conventions/${con.id}/logo`, { method: 'POST', json: {} }).then(({ assetId }) => {
    const next = doc.getCard(cardId) as Card<'board'> | undefined
    if (!assetId || next?.type !== 'board' || next.deletedAt || next.purged || next.content.assetId ||
        !doc.canWriteObject(next) || boardConvention(next.content)?.id !== con.id) return
    doc.silent({ [cardId]: { content: { ...next.content, assetId } } as Partial<Card> })
  }).catch(() => {}).finally(() => logos.delete(cardId))
  logos.set(cardId, work)
  return work
}

/** The edition a link card or convention board tile stands for. */
function editionOf(card: Card | undefined): string | null {
  if (card?.type === 'link') return typeof (card as Card<'link'>).content?.url === 'string' ? conventionId((card as Card<'link'>).content.url) : null
  if (card?.type === 'board') return boardConvention(card.content)?.id ?? null
  return null
}

const pending = new Map<string, Promise<boolean>>()
/** Fetch the edition again and save it on the card. False when cons.fyi has nothing to give (catalog off, or a mismatch). */
export function refreshConvention(id: string): Promise<boolean> {
  const card = doc.getCard(id)
  if (doc.isReadOnly() || !doc.canWriteObject(card)) return Promise.resolve(false)
  const edition = editionOf(card)
  if (!edition) return Promise.resolve(false)
  const key = id + '/' + edition
  const current = pending.get(key)
  if (current) return current
  const work = api<{ event: unknown; checkedAt?: number }>(`/api/conventions/${edition}`).then(response => {
    const event = readEdition(response.event)
    const next = doc.getCard(id)
    if (!event || event.id !== edition || !next || next.deletedAt || next.purged ||
        !doc.canWriteObject(next) || editionOf(next) !== edition) return false
    const checkedAt = response.checkedAt ?? Date.now()
    if (next.type === 'link') {
      doc.silent({ [id]: { content: { ...next.content, ...conventionContent(edition, event, checkedAt) } } as Partial<Card> })
      return true
    }
    const tile = next as Card<'board'>
    const patches: Record<Id, Partial<Obj>> = {
      [id]: { content: { ...tile.content, ...conventionBoardContent(tile.content.boardId, edition, event, checkedAt) } } as Partial<Card>,
    }
    // A board still named after the bare id (cons.fyi didn't answer when it was made) takes the real name.
    const board = doc.getBoard(tile.content.boardId)
    const name = event.name.slice(0, BOARD_TITLE_MAX), title = typeof board?.title === 'string' ? board.title : ''
    if (board && doc.canWriteObject(board) && title !== name && (!title.trim() || title === editionTitle(edition))) {
      patches[board.id] = { title: name } as Partial<Board>
    }
    doc.silent(patches)
    if (event.officialUrl && !tile.content.assetId) void fetchConventionLogo(id)
    return true
  }).finally(() => pending.delete(key))
  pending.set(key, work)
  return work
}

/** A card that stands for a cons.fyi edition: a convention board's tile, or a convention link card. */
export function isConventionCard(card: Card | undefined): boolean {
  if (card?.type === 'link') return typeof (card as Card<'link'>).content?.url === 'string' && !!conventionId((card as Card<'link'>).content.url)
  return card?.type === 'board' && !!boardConvention(card.content)
}

const [refreshing, setRefreshing] = createSignal<ReadonlySet<Id>>(new Set())
/** A refresh asked for from the card's menu is under way: the card says so. */
export const refreshingConvention = (id: Id) => refreshing().has(id)

/** "Refresh details" in the card menu. The card shows it's checking; a miss says why in a toast. */
export function refreshConventionNow(id: Id) {
  setRefreshing((s) => new Set(s).add(id))
  refreshConvention(id)
    .then((ok) => { if (!ok) showToast('No newer details on cons.fyi right now.') },
      (e) => showToast(e instanceof ApiError && e.status === 404 ? 'cons.fyi doesn’t list this convention.' : 'Couldn’t refresh the details. Try again later.'))
    .finally(() => setRefreshing((s) => { const n = new Set(s); n.delete(id); return n }))
}
