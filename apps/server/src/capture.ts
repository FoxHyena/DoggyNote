import { safeHref } from '@doggynote/core'
import { COPY } from '@doggynote/theme'
import type { Context } from 'hono'
import { z } from 'zod'
import { sha256Hex } from './crypto.ts'
import type { AppEnv } from './env.ts'
import { prepareNote } from './notes.ts'
import { notifyRooms } from './realtime.ts'
import type { IncomingChange } from './sync.ts'

// Capture only creates fresh, unparented cards in the authenticated user's Inbox.
const base = {
  id: z.uuid(), kind: z.literal('card'), boardId: z.string(), createdAt: z.number().int().nonnegative(),
  x: z.literal(0), y: z.literal(0), w: z.number().positive(), h: z.number().nonnegative(),
  z: z.literal(1), color: z.literal('none'), columnId: z.null(), order: z.literal(0),
}
const sizes = z.array(z.enum(['thumb', 'small', 'medium', 'full'])).length(4).refine(v => new Set(v).size === 4)
const captureCard = z.discriminatedUnion('type', [
  z.strictObject({ ...base, type: z.literal('note'), content: z.strictObject({ md: z.string() }) }),
  z.strictObject({ ...base, type: z.literal('image'), content: z.strictObject({
    assetId: z.uuid(), width: z.number().int().positive(), height: z.number().int().positive(), sizes,
  }) }),
  z.strictObject({ ...base, type: z.literal('link'), content: z.strictObject({
    url: z.string().refine(v => !!safeHref(v)), status: z.enum(['pending', 'ok']), title: z.string().optional(), siteName: z.string().optional(),
  }) }),
  z.strictObject({ ...base, type: z.literal('movie'), content: z.strictObject({
    kind: z.enum(['movie', 'tv']), title: z.string(), status: z.literal('pending'), tmdbId: z.number().int().positive().optional(),
    imdbId: z.string().regex(/^tt\d+$/).optional(),
  }).refine(v => v.tmdbId != null || v.imdbId != null) }),
])

export async function createInInbox(c: Context<AppEnv>, changes: IncomingChange[]) {
  const db = c.env.DB, user = c.get('user').id, inbox = `toybox:${user}`
  const cards = []
  for (const { patch } of changes) {
    const parsed = captureCard.safeParse(patch)
    if (!parsed.success) return c.json({ error: 'Invalid Inbox capture' }, 400)
    if (parsed.data.boardId !== inbox) return c.json({ error: 'Choose your own Inbox' }, 403)
    cards.push(parsed.data)
  }
  // The schema supplies a deterministic key order. Store only a digest of the original intent.
  const requested = await Promise.all(cards.map(async card => ({ card, hash: await sha256Hex(JSON.stringify(card)) })))
  const { results } = await db.prepare('SELECT id,user_id,request_hash FROM quick_captures WHERE id IN (SELECT value FROM json_each(?1))')
    .bind(JSON.stringify(cards.map(card => card.id))).all<{ id: string; user_id: string; request_hash: string }>()
  const receipts = new Map(results.map(row => [row.id, row]))
  const fresh = []
  for (const item of requested) {
    const receipt = receipts.get(item.card.id)
    if (!receipt) fresh.push(item)
    else if (receipt.user_id !== user || receipt.request_hash !== item.hash) return c.json({ error: 'Capture ID unavailable' }, 409)
  }
  if (!fresh.length) return c.json({ ok: true })

  const now = Date.now()
  const board = { id: inbox, kind: 'board', parentId: null, title: COPY.unsorted, icon: 'ball', color: 'gold', createdAt: now }
  const seq = "(SELECT value FROM counters WHERE name='seq')"
  const stmts = [
    db.prepare("UPDATE counters SET value=value+1 WHERE name IN ('seq','access_revision') AND NOT EXISTS (SELECT 1 FROM objects WHERE id=?1)").bind(inbox),
    db.prepare(`INSERT OR IGNORE INTO objects(id,kind,data,seq,updated_at,updated_by,owner_id) VALUES(?1,'board',?2,${seq},?3,?4,?4)`)
      .bind(inbox, JSON.stringify(board), now, user),
  ]
  // D1 executes the whole batch in one transaction. A concurrent matching request
  // skips every write for its cards. A different request or an ordinary object's
  // primary-key collision rolls back the entire batch, including the Inbox bootstrap.
  const missing = 'NOT EXISTS (SELECT 1 FROM quick_captures WHERE id=?1)'
  for (const { card, hash } of fresh) {
    stmts.push(db.prepare(`UPDATE counters SET value=value+1 WHERE name='seq' AND ${missing}`).bind(card.id))
    stmts.push(db.prepare(`INSERT INTO objects(id,kind,board_id,data,seq,updated_at,updated_by,owner_id)
      SELECT ?1,'card',?2,?3,${seq},?4,?5,?5 WHERE ${missing}`).bind(card.id, inbox, JSON.stringify(card), now, user))
    if (card.type === 'note') {
      let note
      try { note = await prepareNote(db, card.id, card.content.md, undefined, 0, null) }
      catch { return c.json({ error: 'Invalid or oversized note' }, 400) }
      stmts.push(db.prepare(`INSERT INTO note_states(id,state,revision) SELECT ?1,?2,1 WHERE ${missing}`).bind(card.id, note.state))
    }
    stmts.push(db.prepare('INSERT OR IGNORE INTO quick_captures(id,user_id,request_hash) VALUES(?1,?2,?3)').bind(card.id, user, hash))
  }
  try { await db.batch(stmts) } catch (error) {
    const reason = String(error)
    if (reason.includes('Capture ID unavailable') || reason.includes('UNIQUE constraint failed: objects.id')) return c.json({ error: 'Capture ID unavailable' }, 409)
    if (reason.includes('Capture Inbox unavailable') || reason.includes('Capture image unavailable')) return c.json({ error: 'The Inbox or image is unavailable' }, 403)
    throw error
  }
  await notifyRooms(c.env, [inbox])
  return c.json({ ok: true })
}
