import { movieRefFromUrl } from './movie.ts'
import { calendarDay } from './todo.ts'
import type { CardContent } from './model.ts'

export const editionId = /^[a-z0-9][a-z0-9-]{0,119}$/
export type ConventionEdition = {
  id: string; name: string; startDate: string; endDate: string
  venue?: string; address?: string; officialUrl?: string; canceled?: boolean
}

/** Read only the fields shown on a card. Provider data and synced snapshots are untrusted. */
export function readEdition(value: unknown): ConventionEdition | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  if (typeof v.id !== 'string' || !editionId.test(v.id) || typeof v.name !== 'string' || !v.name.trim() ||
      !calendarDay(v.startDate) || !calendarDay(v.endDate) || v.endDate < v.startDate) return null
  const raw = v.officialUrl ?? v.url
  let officialUrl: string | undefined
  if (typeof raw === 'string') {
    try { const u = new URL(raw); if (u.protocol === 'https:' || u.protocol === 'http:') officialUrl = u.href } catch { /* Optional organizer link. */ }
  }
  return { id: v.id, name: v.name.slice(0, 300), startDate: v.startDate, endDate: v.endDate,
    ...(typeof v.venue === 'string' && { venue: v.venue.slice(0, 300) }),
    ...(typeof v.address === 'string' && { address: v.address.slice(0, 500) }),
    ...(officialUrl && { officialUrl }), ...(v.canceled === true && { canceled: true }) }
}

export function conventionId(url: string): string | null {
  try {
    const u = new URL(url)
    const id = u.pathname.replace(/^\//, '').replace(/\/$/, '')
    return ['https:', 'http:'].includes(u.protocol) && u.hostname === 'cons.fyi' && !u.port &&
      !u.username && !u.password && editionId.test(id) && !['about', 'login', 'logout', 'settings', 'account'].includes(id) ? id : null
  } catch { return null }
}

/** The edition's name, or its id spaced out when cons.fyi hasn't answered. */
export const editionTitle = (id: string, edition?: ConventionEdition | null) => edition?.name ?? id.replaceAll('-', ' ')
const snapshot = (edition?: ConventionEdition, checkedAt?: number) =>
  edition ? { edition, ...(typeof checkedAt === 'number' && Number.isFinite(checkedAt) && { checkedAt }) } : {}

export function conventionContent(id: string, edition?: ConventionEdition, checkedAt?: number): CardContent['link'] {
  return { url: `https://cons.fyi/${id}`, siteName: 'cons.fyi', title: editionTitle(id, edition), status: 'ok', ...snapshot(edition, checkedAt) }
}

/** A convention board's tile: the board, its cons.fyi page and the last details seen there. */
export function conventionBoardContent(boardId: string, id: string, edition?: ConventionEdition, checkedAt?: number): CardContent['board'] {
  return { boardId, conventionUrl: `https://cons.fyi/${id}`, ...snapshot(edition, checkedAt) }
}

/** The convention a board tile stands for, if any. Synced content is untrusted: anything malformed reads as none. */
export function boardConvention(content: unknown): { id: string; url: string; edition: ConventionEdition | null; checkedAt?: number } | null {
  if (!content || typeof content !== 'object') return null
  const c = content as Record<string, unknown>
  const id = typeof c.conventionUrl === 'string' ? conventionId(c.conventionUrl) : null
  if (!id) return null
  const edition = readEdition(c.edition)
  return { id, url: `https://cons.fyi/${id}`, edition: edition?.id === id ? edition : null,
    ...(edition?.id === id && typeof c.checkedAt === 'number' && Number.isFinite(c.checkedAt) && { checkedAt: c.checkedAt }) }
}

function movieCardFromUrl(url: string) {
  const ref = movieRefFromUrl(url)
  if (!ref) return null
  const content: CardContent['movie'] = {
    kind: 'imdbId' in ref ? 'movie' : ref.kind, ...ref, title: '', status: 'pending',
  }
  return { type: 'movie' as const, content }
}

function conventionCardFromUrl(url: string) {
  const id = conventionId(url)
  return id ? { type: 'link' as const, content: conventionContent(id) } : null
}

/**
 * Pasted links and Inbox capture use the same source definitions. In an Inbox a convention
 * stays this link card; on a board the chooser and paste make it a board of its own
 * (`conventionBoardContent`), since a board made inside an Inbox can't be moved out of it.
 */
export const smartSources = [
  { id: 'movie', name: 'Movies & TV', fromUrl: movieCardFromUrl },
  { id: 'convention', name: 'Conventions', fromUrl: conventionCardFromUrl },
] as const

export function smartUrl(url: string) {
  for (const source of smartSources) {
    const card = source.fromUrl(url)
    if (card) return card
  }
  return null
}
