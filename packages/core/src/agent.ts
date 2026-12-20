import { z } from 'zod'
import { CARD_COLORS } from '@doggynote/theme'
import { isInkMark, MAX_INK_COORD, MAX_INK_POINTS } from './ink.ts'
import { BOARD_INK_MAX_SPAN, isSketchPaper } from './sketch.ts'
import { conventionId, editionId } from './smartCard.ts'
import { calendarDay } from './todo.ts'
import { TABLE_CAPS } from './table.ts'

/** Object ids key plain maps on every client, so built-in property names are refused. */
export const isReservedId = (id: string) => id === 'prototype' || Object.hasOwn(Object.prototype, id)
const id = z.string().regex(/^[a-zA-Z0-9_:-]{1,64}$/).refine((v) => !isReservedId(v), 'Reserved identifier')
const stamp = z.number().int().nonnegative()
const text = z.string().max(200_000)
// A named tint, or a custom `#RRGGBB` (stored normalised, as the picker writes it).
const color = z.union([z.enum(CARD_COLORS), z.string().regex(/^#[\dA-Fa-f]{6}$/).transform((v) => v.toUpperCase() as `#${string}`)])
const common = { id, createdAt: stamp, deletedAt: stamp.nullable().optional(), burialId: id.nullable().optional(), purged: z.boolean().optional() }
const card = {
  ...common, kind: z.literal('card'), boardId: id,
  x: z.number().finite().min(-1_000_000).max(1_000_000), y: z.number().finite().min(-1_000_000).max(1_000_000),
  w: z.number().finite().positive().max(10_000), h: z.number().finite().positive().max(100_000),
  z: z.number().finite(), color, columnId: id.nullable().optional(), areaId: id.nullable().optional(), order: z.number().finite().optional(),
}
const safeUrl = z.string().max(4096).refine((v) => { try { return ['https:', 'http:'].includes(new URL(v).protocol) } catch { return false } }, 'Use an http or https URL')
const conventionEdition = z.strictObject({
  id: z.string().regex(editionId), name: z.string().trim().min(1).max(300),
  startDate: z.string().refine(calendarDay), endDate: z.string().refine(calendarDay),
  venue: z.string().max(300).optional(), address: z.string().max(500).optional(),
  officialUrl: safeUrl.optional(), canceled: z.boolean().optional(),
}).refine(event => event.startDate <= event.endDate, 'Convention ends before its start date')
const rendition = z.enum(['thumb', 'small', 'medium', 'full'])
export const stickerObjectSchema = z.strictObject({
  ...common, kind: z.literal('sticker'), boardId: id, areaId: id.nullable().optional(),
  x: z.number().finite().min(-1_000_000).max(1_000_000), y: z.number().finite().min(-1_000_000).max(1_000_000),
  w: z.number().finite().min(32).max(1024), angle: z.number().finite().min(-180).max(180), z: z.number().finite().min(-1e9).max(1e9),
  content: z.strictObject({ assetId: z.uuid(), stickerId: z.string().min(1).max(128), packName: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/), emoji: z.string().max(64),
    width: z.number().int().min(1).max(512), height: z.number().int().min(1).max(512), format: z.enum(['static', 'tgs', 'webm']) }),
}).refine((s) => s.w * s.content.height / s.content.width <= 1024 && s.content.width / s.content.height <= 16 && s.content.height / s.content.width <= 16, 'Sticker bounds exceed limits')
/** One mark of ink on a sketch or board ink card. Sync validates strokes with this too. */
export const strokeObjectSchema = z.strictObject({
  ...common, kind: z.literal('stroke'), boardId: id, cardId: id,
  tool: z.enum(['pen', 'highlighter']), color: z.string().regex(/^#[0-9a-f]{6}$/i),
  width: z.number().finite().min(0.1).max(2000), opacity: z.number().finite().min(0.05).max(1), order: stamp,
  points: z.array(z.strictObject({ x: z.number().finite().min(0).max(MAX_INK_COORD), y: z.number().finite().min(0).max(MAX_INK_COORD) })).min(1).max(MAX_INK_POINTS),
  bounds: z.strictObject({ x: z.number().finite(), y: z.number().finite(), w: z.number().finite(), h: z.number().finite() }),
}).refine(isInkMark, 'Invalid stroke geometry')
const count = z.number().int().nonnegative().max(100_000)
const names = z.array(z.string().max(200)).max(50)
const movieInfo = z.strictObject({
  runtime: count.optional(), seasons: count.optional(), episodes: count.optional(), genres: names.optional(), overview: z.string().max(10_000).optional(),
  providers: z.strictObject({ region: z.string().regex(/^[A-Z]{2}$/), link: safeUrl.optional(), stream: names.optional(), rent: names.optional(), buy: names.optional() }).optional(),
  fetchedAt: stamp,
})
/** An agent names the title (TMDB or IMDb id); the app fetches the poster and details. */
const movieContent = z.strictObject({
  tmdbId: z.number().int().positive().optional(), kind: z.enum(['movie', 'tv']), title: z.string().max(1000), year: z.number().int().min(1800).max(3000).optional(),
  imdbId: z.string().regex(/^tt\d{5,10}$/).optional(), assetId: id.optional(), watched: z.boolean().optional(), watchedAt: stamp.nullable().optional(),
  details: z.boolean().optional(), status: z.enum(['pending', 'ok', 'error']).optional(), info: movieInfo.optional(),
}).refine((m) => m.tmdbId !== undefined || m.imdbId !== undefined, 'Give the title’s tmdbId (with kind) or imdbId')
/**
 * A table as an agent writes it (see tableAgent.ts): columns, then rows of cells in column order.
 * Ids come from read_board and may be left out; the server turns this into the stored fields.
 */
const tableColor = z.enum(CARD_COLORS)
const tableCell = z.union([
  z.string().max(TABLE_CAPS.cell), z.number().finite(), z.boolean(), z.null(),
  z.strictObject({ value: z.union([z.string().max(TABLE_CAPS.cell), z.number().finite(), z.boolean(), z.null()]).optional(), bold: z.boolean().optional(), align: z.enum(['left', 'center', 'right']).optional(), color: tableColor.optional() }),
])
const tableContent = z.strictObject({
  title: z.string().max(1000),
  columns: z.array(z.strictObject({
    id: z.string().optional(), name: z.string().max(TABLE_CAPS.name), type: z.enum(['text', 'number', 'checkbox', 'date', 'select', 'rating']).optional(),
    width: z.number().finite().positive().max(1000).optional(), align: z.enum(['left', 'center', 'right']).optional(),
    options: z.array(z.strictObject({ id: z.string().optional(), name: z.string().max(TABLE_CAPS.name), color: tableColor.optional() })).max(TABLE_CAPS.options).optional(),
  })).min(1).max(TABLE_CAPS.cols),
  rows: z.array(z.strictObject({ id: z.string().optional(), color: tableColor.optional(), cells: z.array(tableCell).max(TABLE_CAPS.cols) })).max(TABLE_CAPS.rows),
})
export const agentObjectSchema = z.discriminatedUnion('kind', [
  stickerObjectSchema,
  strokeObjectSchema,
  z.strictObject({ ...common, kind: z.literal('board'), parentId: id.nullable(), title: z.string().max(200), icon: z.enum(['paw', 'bone', 'ball', 'collar', 'kennel', 'bowl', 'star', 'heart']), color, hideDone: z.boolean().optional() }),
  z.discriminatedUnion('type', [
    z.strictObject({ ...card, type: z.literal('note'), content: z.strictObject({ md: text }) }),
    z.strictObject({ ...card, type: z.literal('todo'), planning: z.record(id, z.strictObject({ due: z.string().refine(calendarDay).optional(), scheduled: z.string().refine(calendarDay).optional(), flagged: z.boolean().optional() })).optional(), content: z.strictObject({ title: z.string().max(1000), items: z.array(z.strictObject({ id, text: z.string().max(10_000), done: z.boolean(), doneAt: stamp.nullable().optional() })).max(1000), sortDone: z.boolean().optional(), hideDone: z.boolean().optional() }) }),
    z.strictObject({ ...card, type: z.literal('board'), content: z.strictObject({ boardId: id, conventionUrl: safeUrl.refine((v) => !!conventionId(v), 'Use a cons.fyi edition link').optional(), edition: conventionEdition.optional(), checkedAt: stamp.optional(), assetId: id.optional() }) }),
    z.strictObject({ ...card, columnId: z.null().optional(), areaId: z.null().optional(), type: z.literal('area'), content: z.strictObject({ title: z.string().max(1000) }) }),
    z.strictObject({ ...card, columnId: z.null().optional(), type: z.literal('column'), content: z.strictObject({ title: z.string().max(1000) }) }),
    z.strictObject({ ...card, type: z.literal('link'), content: z.strictObject({ url: safeUrl, checkedAt: stamp.optional(), edition: conventionEdition.optional(), title: z.string().max(1000).optional(), description: z.string().max(10_000).optional(), image: safeUrl.optional(), siteName: z.string().max(1000).optional(), status: z.enum(['pending', 'ok', 'error']).optional() }) }),
    z.strictObject({ ...card, type: z.literal('image'), content: z.strictObject({ assetId: id, width: z.number().positive().finite(), height: z.number().positive().finite(), caption: z.string().max(10_000).optional(), sizes: z.array(rendition).max(4).optional() }) }),
    z.strictObject({ ...card, type: z.literal('file'), content: z.strictObject({ assetId: id, name: z.string().min(1).max(200), size: stamp.max(50 * 1024 * 1024), mime: z.string().max(200), status: z.enum(['ok']).optional(), thumb: z.strictObject({ width: z.number().positive().finite(), height: z.number().positive().finite() }).optional() }) }),
    z.strictObject({ ...card, type: z.literal('movie'), content: movieContent }),
    z.strictObject({ ...card, type: z.literal('sketch'), sketchTitle: z.string().max(1000).nullable().optional(), sketchPaper: z.string().refine(isSketchPaper, 'Use a #RRGGBB paper colour').nullable().optional(), content: z.strictObject({ title: z.string().max(1000), width: z.number().finite().min(1).max(10_000), height: z.number().finite().min(1).max(10_000), background: z.string().refine(isSketchPaper, 'Use a #RRGGBB paper colour') }) }),
    z.strictObject({ ...card, columnId: z.null().optional(), type: z.literal('ink'), content: z.strictObject({ width: z.number().finite().positive().max(BOARD_INK_MAX_SPAN + 300), height: z.number().finite().positive().max(BOARD_INK_MAX_SPAN + 300) }) }),
    z.strictObject({ ...card, type: z.literal('table'), content: tableContent }),
    z.strictObject({ ...card, type: z.literal('swatch'), content: z.strictObject({ hex: z.string().regex(/^#[0-9A-F]{6}$/), name: z.string().max(1000).optional() }) }),
  ]),
  z.strictObject({ ...common, kind: z.literal('connection'), boardId: id, from: id, to: id, fromItemId: id.nullable().optional(), toItemId: id.nullable().optional(), fromSide: z.enum(['top', 'right', 'bottom', 'left']).nullable().optional(), toSide: z.enum(['top', 'right', 'bottom', 'left']).nullable().optional(), arrow: z.enum(['end', 'none']) }),
  z.strictObject({ ...common, kind: z.literal('comment'), boardId: id, cardId: id, authorId: id, author: z.string().max(64), text: z.string().max(20_000), editedAt: stamp.nullable().optional(), resolvedAt: stamp.nullable().optional() }),
])

/** Full replacement shapes deliberately reject arbitrary sync metadata and unknown fields. */
export const agentOperationSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), object: agentObjectSchema }),
  z.strictObject({ action: z.literal('replace'), expectedRevision: stamp, object: agentObjectSchema }),
  z.strictObject({ action: z.literal('trash'), id, expectedRevision: stamp }),
  z.strictObject({ action: z.literal('restore'), id, expectedRevision: stamp }),
])
export const agentProposalSchema = z.strictObject({
  idempotencyKey: z.string().min(8).max(100).regex(/^[a-zA-Z0-9_-]+$/),
  label: z.string().trim().min(1).max(160),
  operations: z.array(agentOperationSchema).min(1).max(200),
})
export type AgentObject = z.infer<typeof agentObjectSchema>
export type AgentOperation = z.infer<typeof agentOperationSchema>
export type AgentProposalInput = z.infer<typeof agentProposalSchema>
export type AgentChange = { id: string; before: AgentObject | null; after: AgentObject; expectedRevision: number | null }
