import { profileName } from '@doggynote/core'
import { Hono, type Context } from 'hono'
import { agentProposalSchema, type AgentChange, type AgentObject, type AgentProposalInput } from '@doggynote/core/agent'
import { z } from 'zod'
import type { AppEnv, User } from './env.ts'
import { requireUser } from './auth.ts'
import { randomToken, sha256Hex } from './crypto.ts'
import { loadAccess, type Access } from './access.ts'
import { deniedChanges, ownerFor, deletedCommentOwner, stampComment } from './sync.ts'
import { checkPositionLocks, positionWriteGuards } from './position.ts'
import { checkAreaRemovals } from './areas.ts'
import { LABEL_FIELD, TASK_FIELD, taskPlan, taskField, TABLE_FIELD, fromAgentTable, tableLimitError, toAgentTable } from '@doggynote/core'

// Agents don't handle labels yet: they never see label fields, and a whole-object
// replacement keeps the ones already there.
const labelFields = (o: object) => Object.fromEntries(Object.entries(o).filter(([key]) => LABEL_FIELD.test(key)))
/** Labels and sync membership stay app-only: agents neither read nor write them. Tables read as the agent shape. */
const withoutLabels = <T extends object>(o: T): T => {
  const clean = Object.fromEntries(Object.entries(o).filter(([key]) => !LABEL_FIELD.test(key) && key !== 'syncId')) as T
  const card = clean as unknown as AgentObject
  if (card.kind === 'card' && card.type === 'todo') {
    const plain = Object.fromEntries(Object.entries(card).filter(([key]) => !TASK_FIELD.test(key)))
    const items = Array.isArray(card.content?.items) ? card.content.items.filter(item => typeof item?.id === 'string') : []
    const planning = Object.fromEntries(items.map(i => [i.id, taskPlan(card, i.id)] as const).filter(([, plan]) => Object.keys(plan).length))
    return { ...plain, ...(Object.keys(planning).length && { planning }) } as T
  }
  return isTable(clean) ? agentTable(clean) as T : clean
}
const isTable = (o: object): o is AgentObject & { kind: 'card'; type: 'table' } => (o as { kind?: string }).kind === 'card' && (o as { type?: string }).type === 'table'
/** A table card with its stored row, column and cell fields replaced by the agent's `content`. */
const agentTable = (o: object): object => {
  const keep = Object.fromEntries(Object.entries(o).filter(([key]) => !TABLE_FIELD.test(key) && key !== 'content'))
  return { ...keep, content: toAgentTable(o) }
}

const assetOf = (o: { kind: string; content?: unknown }): string | undefined => (o.kind === 'card' ? (o.content as { assetId?: string } | undefined)?.assetId : undefined)

type Credential = { id: string; user_id: string; name: string; mode: 'read' | 'propose'; board_ids: string; expires_at: number; revoked_at: number | null }
type AgentEnv = AppEnv & { Variables: AppEnv['Variables'] & { agent: Credential } }
type Row = { id: string; data: string; seq: number; owner_id: string | null }
type Proposal = { id: string; credential_id: string; user_id: string; label: string; status: string; changes: string; applied_revisions: string | null; created_at: number; applied_at: number | null; request_hash: string }
type RecordObject = { object: AgentObject; revision: number; owner: string | null }
const DAY = 86_400_000
const MAX_UPLOADS_PER_DAY = 1000
/** The guard SQL in applyProposal quotes ids inline, so they are re-checked right before. */
const SAFE_ID = /^[a-zA-Z0-9_:-]{1,64}$/
// false marks explicit coordinates. Omission preserves the original proposal wire format.
const stagedProposalSchema = agentProposalSchema.extend({ placeImagesBelowBoard: z.union([z.string().regex(SAFE_ID), z.literal(false)]).optional() })
type PriorRequest = Pick<Proposal, 'id' | 'status' | 'request_hash'>
const active = (o: AgentObject) => !o.deletedAt && !o.purged
const onBoard = (o: AgentObject) => o.kind === 'board' ? o.id : o.boardId
const error = (message: string) => { throw new Error(message) }
const credentialsSchema = z.strictObject({ name: z.string().trim().min(1).max(80), mode: z.enum(['read', 'propose']), boardIds: z.array(z.string().regex(/^[a-zA-Z0-9_:-]{1,64}$/)).min(1).max(100), expiresInDays: z.number().int().min(1).max(90).default(90) })

async function records(db: D1Database): Promise<Map<string, RecordObject>> {
  const { results } = await db.prepare('SELECT id,data,seq,owner_id FROM objects').all<Row>()
  return new Map(results.map((r) => [r.id, { object: JSON.parse(r.data), revision: r.seq, owner: r.owner_id }]))
}

/** Objects matching `ids` by id (or, with `board_id`, everything on those boards); polling must not scan the table. */
async function recordsFor(db: D1Database, ids: Iterable<string>, column: 'id' | 'board_id' = 'id'): Promise<Map<string, RecordObject>> {
  const list = [...new Set(ids)], out = new Map<string, RecordObject>()
  for (let i = 0; i < list.length; i += 90) {
    const chunk = list.slice(i, i + 90)
    const { results } = await db.prepare(`SELECT id,data,seq,owner_id FROM objects WHERE ${column} IN (${chunk.map((_, j) => `?${j + 1}`).join(',')})`).bind(...chunk).all<Row>()
    for (const r of results) out.set(r.id, { object: JSON.parse(r.data), revision: r.seq, owner: r.owner_id })
  }
  return out
}

/** Scope follows canonical ancestry, always intersected with the user's current access. */
export function inAgentScope(access: Access, credential: Pick<Credential, 'board_ids'>, boardId: string): boolean {
  return withinRoots(access, new Set<string>(JSON.parse(credential.board_ids)), boardId)
}

function withinRoots(access: Access, roots: Set<string>, boardId: string): boolean {
  const seen = new Set<string>()
  let current: string | null = boardId
  while (current && !seen.has(current)) {
    if (roots.has(current)) return true
    seen.add(current)
    current = access.boards.get(current)?.parentId ?? null
  }
  return false
}

function readable(access: Access, credential: Credential, userId: string, row: RecordObject): boolean {
  return (!row.owner || row.owner === userId) && access.canRead(onBoard(row.object)) && inAgentScope(access, credential, onBoard(row.object))
}

function schemaError(result: { error: z.ZodError }) {
  return result.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'request'}: ${i.message}`).join('; ')
}

/** Sync membership (`syncId`) is the app's, not the agent's, so it never counts as a difference. */
export function sameAgentState(a: AgentObject, b: AgentObject): boolean {
  const normalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key, v]) => !(key === 'h' && (value as { kind?: string; type?: string }).kind === 'card' && (value as { type?: string }).type !== 'area') && key !== 'syncId' && v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, v]) => [key, normalize(v)]))
    return value
  }
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b))
}

/** Resolve and validate one proposal without touching live objects. */
export async function prepareAgentChanges(db: D1Database, access: Access, credential: Credential, user: User, input: AgentProposalInput): Promise<AgentChange[]> {
  // New images cannot move existing families. Only check their ids for a collision.
  const imageIds = input.operations.flatMap(op => op.action === 'create' && op.object.kind === 'card' && op.object.type === 'image' ? [op.object.id] : [])
  const all = imageIds.length === input.operations.length ? await recordsFor(db, imageIds) : await records(db)
  const changes = new Map<string, AgentChange>()
  for (const operation of input.operations) {
    const id = 'object' in operation ? operation.object.id : operation.id
    if (changes.has(id)) error('Only one operation per object is allowed')
    const previous = all.get(id)
    if (operation.action === 'create' ? !!previous : !previous) error('An object was created or removed; refresh the board')
    if (operation.action !== 'create' && previous!.revision !== operation.expectedRevision) error('Revision conflict; read the board again')
    if (previous && !readable(access, credential, user.id, previous)) error('Object is outside this connection’s scope')
    if (operation.action === 'create' && /^(home|toybox)(:|$)/.test(id)) error('Reserved board identifier')
    let after: AgentObject
    if ('object' in operation) {
      after = { ...(previous ? labelFields(previous.object) : {}), ...structuredClone(operation.object) } as AgentObject
      // A table arrives as columns and rows; it is stored (and proposed) as its flat fields, so approving,
      // rebasing, reversing and comparing work as for any card. Fields the agent left out are gone.
      if (after.kind === 'card' && after.type === 'todo') {
        const { planning, ...todo } = after
        const fields: Record<string, unknown> = {}
        for (const item of todo.content.items) {
          const plan = planning ? planning[item.id] : previous && taskPlan(previous.object, item.id)
          if (!plan) continue
          for (const key of ['scheduled', 'due', 'flagged'] as const) if (plan[key] != null) fields[taskField(item.id, key)] = plan[key]
        }
        after = { ...todo, ...fields }
      }
      if (isTable(after)) {
        const flat = fromAgentTable(after.content, previous && isTable(previous.object) ? previous.object : undefined)
        if (!flat.ok) error(flat.error)
        else after = { ...Object.fromEntries(Object.entries(after).filter(([key]) => key !== 'content')), ...flat.fields } as unknown as AgentObject
        const tooBig = tableLimitError(after)
        if (tooBig) error(`Table: ${tooBig}`)
      }
    }
    else after = { ...previous!.object, deletedAt: operation.action === 'trash' ? Date.now() : null }
    if (operation.action === 'create') after.createdAt = Date.now()
    if (after.purged) error('Permanent deletion is unavailable to agents')
    if (previous && (previous.object.kind !== after.kind || (previous.object.kind === 'card' && after.kind === 'card' && previous.object.type !== after.type))) error('Object type cannot change')
    changes.set(id, { id, before: previous?.object ?? null, after, expectedRevision: previous?.revision ?? null })
  }
  // Moving a column includes its children. Comments follow their cards and
  // cross-board connections disappear in the same reversible transaction.
  let added = true
  while (added) {
    added = false
    for (const row of all.values()) {
      if (!readable(access, credential, user.id, row)) continue
      const o = row.object
      if ((o.kind !== 'card' && o.kind !== 'sticker') || changes.has(o.id)) continue
      const parent = changes.get((o.kind === 'card' && o.columnId) || o.areaId || '')
      if (o.areaId && parent?.after.kind === 'card' && parent.after.type === 'area' && (parent.after.deletedAt || parent.after.purged)) {
        const origin = parent.before?.kind === 'card' ? parent.before : parent.after
        changes.set(o.id, { id: o.id, before: o, after: { ...o, x: o.x + origin.x, y: o.y + origin.y, areaId: null }, expectedRevision: row.revision })
        added = true; continue
      }
      if (parent?.after.kind === 'card' && parent.after.boardId !== o.boardId) {
        changes.set(o.id, { id: o.id, before: o, after: { ...o, boardId: parent.after.boardId }, expectedRevision: row.revision })
        added = true
      }
    }
  }
  const next = (id: string) => changes.get(id)?.after ?? all.get(id)?.object
  for (const row of all.values()) {
    if (!readable(access, credential, user.id, row)) continue
    const o = row.object
    // Comments and ink follow their card between boards.
    if (o.kind === 'comment' || o.kind === 'stroke') {
      const card = next(o.cardId)
      if (card?.kind === 'card' && card.boardId !== o.boardId && !changes.has(o.id)) changes.set(o.id, { id: o.id, before: o, after: { ...o, boardId: card.boardId }, expectedRevision: row.revision })
    }
    if (o.kind === 'connection' && active(o)) {
      const from = next(o.from), to = next(o.to)
      if ((from?.kind === 'card' && from.boardId !== o.boardId) || (to?.kind === 'card' && to.boardId !== o.boardId)) {
        if (!changes.has(o.id)) changes.set(o.id, { id: o.id, before: o, after: { ...o, purged: true }, expectedRevision: row.revision })
      }
    }
  }
  if (changes.size > 200) error('This proposal affects more than 200 objects; split it into smaller changes')
  await validateChanges(db, access, credential, user, [...changes.values()])
  return [...changes.values()]
}

/** Renditions of each new image asset this connection uploaded itself, by asset id. */
async function agentUploads(db: D1Database, credential: Credential, user: User, changes: AgentChange[]): Promise<Map<string, Set<string>>> {
  const ids = [...new Set(changes.flatMap((ch) => ch.after.kind === 'card' && ch.after.type === 'image' && assetOf(ch.after) !== (ch.before ? assetOf(ch.before) : undefined) ? [assetOf(ch.after)!] : []))]
  const out = new Map<string, Set<string>>()
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90)
    const { results } = await db.prepare(`SELECT a.id,a.size FROM agent_uploads u JOIN assets a ON a.id=u.asset_id WHERE u.credential_id=?1 AND a.created_by=?2 AND u.asset_id IN (${chunk.map((_, j) => `?${j + 3}`).join(',')})`).bind(credential.id, user.id, ...chunk).all<{ id: string; size: string }>()
    for (const r of results) out.set(r.id, (out.get(r.id) ?? new Set()).add(r.size))
  }
  return out
}
/** An image card may name its connection's own upload once every rendition the app loads is stored
 * (thumb, medium and full always; small when the card lists it). */
function ownUpload(o: AgentObject, uploaded: Map<string, Set<string>>): boolean {
  if (o.kind !== 'card' || o.type !== 'image') return false
  const sizes = uploaded.get(o.content.assetId)
  return !!sizes && ['thumb', 'medium', 'full', ...(o.content.sizes ?? [])].every((s) => sizes.has(s))
}

async function validateChanges(db: D1Database, access: Access, credential: Credential, user: User, changes: AgentChange[]) {
  const created = new Map(changes.filter((c) => !c.before && c.after.kind === 'board').map((c) => [c.id, c.after]))
  const scoped = (id: string, seen = new Set<string>()): boolean => {
    if (seen.has(id)) return false
    seen.add(id)
    const b = created.get(id)
    return b?.kind === 'board' ? !!b.parentId && scoped(b.parentId, seen) : access.canEdit(id) && inAgentScope(access, credential, id)
  }
  const uploaded = await agentUploads(db, credential, user, changes)
  const reused = new Set<string>()
  for (const { before, after } of changes) {
    const asset = after.kind === 'sticker' ? after.content.assetId : assetOf(after)
    const previousAsset = before?.kind === 'sticker' ? before.content.assetId : before && assetOf(before)
    if (asset && asset !== previousAsset && !ownUpload(after, uploaded)) reused.add(asset)
  }
  const visibleCards = new Set<string>(), visibleStickers = new Set<string>()
  if (reused.size) {
    const { results } = await db.prepare(`SELECT DISTINCT o.kind,o.board_id,wanted.value AS asset
      FROM json_each(?1) AS wanted CROSS JOIN objects AS o ON json_extract(o.data,'$.content.assetId')=wanted.value
      WHERE o.kind IN ('card','sticker') AND (o.owner_id IS NULL OR o.owner_id=?2)`).bind(JSON.stringify([...reused]), user.id)
      .all<{ kind: string; board_id: string; asset: string }>()
    for (const row of results) if (access.canRead(row.board_id) && inAgentScope(access, credential, row.board_id)) {
      (row.kind === 'sticker' ? visibleStickers : visibleCards).add(row.asset)
    }
  }
  const patches = changes.map((change) => {
    const after = change.after
    if (!scoped(onBoard(after)) || (change.before && !scoped(onBoard(change.before)))) error('Board is outside the connection’s editable scope')
    const before = change.before
    if (before && before.createdAt !== after.createdAt) error('Creation timestamp cannot change')
    if (before?.kind === 'comment' && after.kind === 'comment' && (before.authorId !== after.authorId || before.author !== after.author)) error('Comment author cannot change')
    // Any card that names an asset (images, files, movie posters) grants reading it.
    const assetId = assetOf(after)
    if (assetId) {
      const existingId = before ? assetOf(before) : undefined
      if (assetId !== existingId && !ownUpload(after, uploaded) && !visibleCards.has(assetId)) error('Use an asset already visible within this connection’s boards, or one this connection uploaded')
    }
    // A sticker can only reuse sticker artwork already visible within the connection's boards.
    if (after.kind === 'sticker') {
      const assetId = after.content.assetId
      const existingId = before?.kind === 'sticker' ? before.content?.assetId : null
      if (assetId !== existingId && !visibleStickers.has(assetId)) error('Use a sticker already visible within this connection’s boards')
    }
    // Protect server-stamped identity while allowing an unchanged foreign
    // comment to follow its card between boards.
    const old = before as unknown as Record<string, unknown> | null
    const value = after as unknown as Record<string, unknown>
    // Full replacements can remove optional fields. Authorize those removals
    // too, while treating omitted and null optional values like normal sync.
    const patch: Record<string, unknown> = old ? Object.fromEntries(
      [...new Set([...Object.keys(old), ...Object.keys(value)])]
        .filter((key) => !(old[key] == null && value[key] == null) && JSON.stringify(old[key]) !== JSON.stringify(value[key]))
        .map((key) => [key, value[key]]),
    ) : { ...after }
    const denied = stampComment(patch, before ? { kind: before.kind, author_id: before.kind === 'comment' ? before.authorId : null } : undefined, after.kind, user)
    if (denied) error(denied)
    if (after.kind === 'comment' && !before) { after.authorId = user.id; after.author = profileName(user) }
    return { id: change.id, patch }
  })
  const denied = await deniedChanges(db, access, user.id, patches)
  if (denied.length) error('A related board, card, comment or asset is no longer editable')
  // A new free image has no locked parent and removes no area. The atomic
  // create guard handles a concurrent object taking its id before approval.
  if (changes.every(({ before, after }) => !before && after.kind === 'card' && after.type === 'image' && !after.columnId && !after.areaId)) return new Map<string, number>()
  const positions = await checkPositionLocks(db, patches)
  if (positions.lockedIds.length || positions.lockedCreateIds.length) error('Unlock the affected area or card layout before applying this proposal')
  const areas = await checkAreaRemovals(db, patches)
  if (areas.conflicts.length) error('Move or detach area members before removing their area')
  for (const [id, version] of areas.versions) {
    if (positions.versions.has(id) && positions.versions.get(id) !== version) error('Area or layout changed; refresh the proposal')
    positions.versions.set(id, version)
  }
  return positions.versions
}

export const agents = new Hono<AgentEnv>()

agents.get('/agent-connection-boards', requireUser, async (c) => {
  const access = await loadAccess(c.env.DB, c.get('user'))
  const { results } = await c.env.DB.prepare("SELECT o.id,json_extract(o.data,'$.title') AS title,u.username FROM objects o LEFT JOIN board_access a ON a.board_id=o.id LEFT JOIN users u ON u.id=a.owner_id WHERE o.kind='board' AND COALESCE(json_extract(o.data,'$.purged'),0)=0 AND COALESCE(json_extract(o.data,'$.deletedAt'),0)=0").all<{ id: string; title: string; username: string | null }>()
  const title = (b: { id: string; title: string }) => b.id.startsWith('toybox:') ? 'Inbox' : b.title || 'Untitled board'
  const titles = new Map(results.filter((b) => access.canRead(b.id)).map((b) => [b.id, title(b)]))
  const boards = results.filter((b) => access.canRead(b.id)).map((b) => {
    let label = title(b)
    if (b.id.startsWith('home:')) label = b.id === access.homeBoardId ? `${label} (yours)` : `Private Doghouse${b.username ? ` · @${b.username}` : ' · former account'}`
    else {
      const parent = access.boards.get(b.id)?.parentId
      if (parent && titles.has(parent)) label += ` · ${titles.get(parent)}`
      if (b.username) label += b.username === c.get('user').username ? ' · yours' : ` · @${b.username}`
    }
    return { id: b.id, label, canEdit: access.canEdit(b.id) }
  }).sort((a, b) => a.label.localeCompare(b.label))
  c.header('cache-control', 'no-store')
  return c.json({ boards })
})

agents.get('/agent-connections', requireUser, async (c) => {
  const { results } = await c.env.DB.prepare('SELECT id,name,mode,board_ids,created_at,expires_at,revoked_at,last_used_at FROM agent_credentials WHERE user_id=?1 AND origin IS NULL ORDER BY created_at DESC').bind(c.get('user').id).all<Record<string, unknown>>()
  return c.json({ connections: results.map((r) => ({ id: r.id, name: r.name, mode: r.mode, boardIds: JSON.parse(r.board_ids as string), createdAt: r.created_at, expiresAt: r.expires_at, revokedAt: r.revoked_at, lastUsedAt: r.last_used_at })) })
})
agents.post('/agent-connections', requireUser, async (c) => {
  const parsed = credentialsSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: schemaError(parsed) }, 400)
  const a = await loadAccess(c.env.DB, c.get('user'))
  if (parsed.data.boardIds.some((id) => parsed.data.mode === 'propose' ? !a.canEdit(id) : !a.canRead(id))) return c.json({ error: 'Choose boards you can access' }, 403)
  const id = crypto.randomUUID(), token = `dn_agent_${randomToken()}`, now = Date.now()
  const expiresAt = now + parsed.data.expiresInDays * DAY
  await c.env.DB.prepare('INSERT INTO agent_credentials(id,user_id,name,token_hash,mode,board_ids,created_at,expires_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)').bind(id, c.get('user').id, parsed.data.name, await sha256Hex(token), parsed.data.mode, JSON.stringify([...new Set(parsed.data.boardIds)]), now, expiresAt).run()
  c.header('cache-control', 'no-store')
  return c.json({ id, token, expiresAt }, 201)
})
agents.delete('/agent-connections/:id', requireUser, async (c) => {
  await c.env.DB.prepare('UPDATE agent_credentials SET revoked_at=?1 WHERE id=?2 AND user_id=?3').bind(Date.now(), c.req.param('id'), c.get('user').id).run()
  return c.json({ ok: true })
})

const machine = new Hono<AgentEnv>()
machine.use('*', async (c, next) => {
  const token = c.req.header('authorization')?.match(/^Bearer (dn_agent_\S+)$/)?.[1]
  if (!token) return c.json({ error: 'Agent connection token required' }, 401)
  const r = await c.env.DB.prepare('SELECT a.*,u.username,u.display_name,u.is_admin FROM agent_credentials a JOIN users u ON u.id=a.user_id WHERE a.token_hash=?1 AND a.revoked_at IS NULL AND a.expires_at>?2').bind(await sha256Hex(token), Date.now()).first<Credential & { username: string; display_name: string | null; is_admin: number }>()
  if (!r) return c.json({ error: 'Agent connection expired or revoked' }, 401)
  c.set('agent', r)
  c.set('user', { id: r.user_id, username: r.username, displayName: r.display_name, isAdmin: !!r.is_admin })
  c.header('cache-control', 'no-store')
  await c.env.DB.prepare('UPDATE agent_credentials SET last_used_at=?1 WHERE id=?2').bind(Date.now(), r.id).run()
  await next()
})
const activeRow = "COALESCE(json_extract(data,'$.purged'),0)=0 AND COALESCE(json_extract(data,'$.deletedAt'),0)=0"

machine.get('/boards', async (c) => {
  const user = c.get('user'), credential = c.get('agent')
  const a = await loadAccess(c.env.DB, user)
  const roots = new Set<string>(JSON.parse(credential.board_ids))
  const ids = [...a.boards.keys()].filter(id => a.canRead(id) && withinRoots(a, roots, id))
  const { results } = await c.env.DB.prepare(`SELECT o.data,o.seq FROM json_each(?1) AS scope CROSS JOIN objects AS o ON o.id=scope.value
    WHERE o.kind='board' AND ${activeRow} AND (o.owner_id IS NULL OR o.owner_id=?2)`).bind(JSON.stringify(ids), user.id).all<Row>()
  const query = (c.req.query('query') ?? '').toLowerCase().slice(0, 200)
  const boards = results.map(row => ({ object: JSON.parse(row.data) as Extract<AgentObject, { kind: 'board' }>, revision: row.seq }))
  return c.json({ boards: boards.filter(b => b.object.title.toLowerCase().includes(query)).map(b => ({
    object: withoutLabels(b.object), revision: b.revision, url: `${new URL(c.req.url).origin}/#/b/${b.object.id}`,
  })) })
})
machine.get('/boards/:id', async (c) => {
  const user = c.get('user'), credential = c.get('agent'), id = c.req.param('id')
  const a = await loadAccess(c.env.DB, user)
  if (!a.canRead(id) || !inAgentScope(a, credential, id)) return c.json({ error: 'Board unavailable' }, 404)
  const board = await c.env.DB.prepare("SELECT data,seq FROM objects WHERE id=?1 AND kind='board' AND (owner_id IS NULL OR owner_id=?2)").bind(id, user.id).first<Row>()
  if (!board) return c.json({ error: 'Board unavailable' }, 404)
  const header = { object: withoutLabels(JSON.parse(board.data)), revision: board.seq }
  if (c.req.query('metadata') === '1') return c.json({ board: header, objects: [], nextCursor: null })
  const after = c.req.query('after') ?? ''
  // Include the board itself in the same ordered stream as its contents for existing callers.
  const { results } = await c.env.DB.prepare(`SELECT id,data,seq FROM objects
    WHERE board_id=?1 AND kind!='board' AND id>?2 AND (owner_id IS NULL OR owner_id=?3) AND ${activeRow}
    UNION ALL SELECT id,data,seq FROM objects WHERE id=?1 AND kind='board' AND id>?2
    AND (owner_id IS NULL OR owner_id=?3) AND ${activeRow} ORDER BY id LIMIT 201`).bind(id, after, user.id).all<Row>()
  const page = results.slice(0, 200)
  return c.json({ board: header, objects: page.map(r => ({ object: withoutLabels(JSON.parse(r.data)), revision: r.seq })), nextCursor: results.length > page.length ? page.at(-1)!.id : null })
})

/** Keep the requested image grid relative until after the idempotency lookup. */
async function placeImageGrid(db: D1Database, input: AgentProposalInput, boardId: string, access: Access, credential: Credential, user: User): Promise<AgentProposalInput> {
  if (!access.canEdit(boardId) || !inAgentScope(access, credential, boardId)) error('Board is outside the connection’s editable scope')
  const origin = await db.prepare(`SELECT COALESCE(MIN(json_extract(data,'$.x')),0) AS x,
    COALESCE(MAX(json_extract(data,'$.y') + COALESCE(json_extract(data,'$.h'),0)) + 80,0) AS y
    FROM objects WHERE board_id=?1 AND kind='card' AND ${activeRow} AND (owner_id IS NULL OR owner_id=?2)
    AND json_extract(data,'$.columnId') IS NULL AND json_extract(data,'$.areaId') IS NULL
    AND json_type(data,'$.x') IN ('integer','real') AND json_type(data,'$.y') IN ('integer','real')`).bind(boardId, user.id).first<{ x: number; y: number }>()
  const operations = input.operations.map(op => {
    if (op.action !== 'create' || op.object.kind !== 'card' || op.object.type !== 'image' || op.object.boardId !== boardId || op.object.columnId || op.object.areaId) throw new Error('Automatic placement requires new, free image cards on the same board')
    return { ...op, object: { ...op.object, x: op.object.x + (origin?.x ?? 0), y: op.object.y + (origin?.y ?? 0) } }
  })
  const positioned = agentProposalSchema.safeParse({ idempotencyKey: input.idempotencyKey, label: input.label, operations })
  if (!positioned.success) throw new Error(schemaError(positioned))
  return positioned.data
}

/** Previous connectors sent only absolute coordinates. Reconstruct their exact
 * request, including every image, caption and offset, to recognize a retry after
 * an upgrade. This only returns an existing proposal, never applies or changes it. */
async function matchesLegacyImageGrid(db: D1Database, input: z.infer<typeof stagedProposalSchema>, prior: PriorRequest) {
  const board = input.placeImagesBelowBoard
  if (board === undefined) return false
  const images = input.operations.flatMap(op => op.action === 'create' && op.object.kind === 'card' && op.object.type === 'image' &&
    /^agent-img-[a-f0-9]{24}$/.test(op.object.id) && op.object.createdAt === 0 && !op.object.columnId && !op.object.areaId ? [op.object] : [])
  const first = images[0]
  if (!first || images.length !== input.operations.length || images.some(image => image.boardId !== first.boardId)) return false
  let operations = input.operations
  if (board !== false) {
    if (board !== first.boardId || first.x !== 0 || first.y !== 0) return false
    const anchor = await db.prepare(`SELECT json_extract(changes,'$[0].after.id') AS id,
      json_extract(changes,'$[0].after.x') AS x,json_extract(changes,'$[0].after.y') AS y
      FROM agent_proposals WHERE id=?1`).bind(prior.id).first<{ id: string; x: number; y: number }>()
    if (anchor?.id !== first.id || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) return false
    operations = images.map(image => ({ action: 'create', object: { ...image, x: anchor.x + image.x, y: anchor.y + image.y } }))
  }
  const legacy = { idempotencyKey: input.idempotencyKey, label: input.label, operations }
  return await sha256Hex(JSON.stringify(legacy)) === prior.request_hash
}

machine.post('/proposals', async (c) => {
  if (c.get('agent').mode !== 'propose') return c.json({ error: 'This connection is read-only' }, 403)
  if (Number(c.req.header('content-length') ?? 0) > 512_000) return c.json({ error: 'Proposal too large' }, 413)
  const raw = await c.req.text()
  if (raw.length > 512_000) return c.json({ error: 'Proposal too large' }, 413)
  let body: unknown
  try { body = JSON.parse(raw || 'null') } catch { return c.json({ error: 'Invalid JSON proposal' }, 400) }
  const parsed = stagedProposalSchema.safeParse(body)
  if (!parsed.success) return c.json({ error: schemaError(parsed) }, 400)
  const hash = await sha256Hex(JSON.stringify(parsed.data))
  const findPrior = () => c.env.DB.prepare('SELECT id,status,request_hash FROM agent_proposals WHERE credential_id=?1 AND request_key=?2')
    .bind(c.get('agent').id, parsed.data.idempotencyKey).first<PriorRequest>()
  const retryResponse = async (prior: PriorRequest) => {
    if (prior.request_hash === hash || await matchesLegacyImageGrid(c.env.DB, parsed.data, prior)) {
      return c.json({ id: prior.id, status: prior.status, reviewInApp: true })
    }
    return c.json({ error: 'Idempotency key already used for another proposal' }, 409)
  }
  const prior = await findPrior()
  if (prior) return retryResponse(prior)
  try {
    const a = await loadAccess(c.env.DB, c.get('user'))
    const input = parsed.data.placeImagesBelowBoard
      ? await placeImageGrid(c.env.DB, parsed.data, parsed.data.placeImagesBelowBoard, a, c.get('agent'), c.get('user'))
      : parsed.data
    const changes = await prepareAgentChanges(c.env.DB, a, c.get('agent'), c.get('user'), input)
    const id = crypto.randomUUID()
    try {
      await c.env.DB.prepare('INSERT INTO agent_proposals(id,credential_id,user_id,request_key,request_hash,label,changes,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)').bind(id, c.get('agent').id, c.get('user').id, parsed.data.idempotencyKey, hash, parsed.data.label, JSON.stringify(changes), Date.now()).run()
    } catch (e) {
      const duplicate = await findPrior()
      if (duplicate) return retryResponse(duplicate)
      throw e
    }
    return c.json({ id, status: 'pending', reviewInApp: true, changedObjects: changes.length }, 201)
  } catch (e) { return c.json({ error: e instanceof Error ? e.message : 'Invalid proposal' }, 409) }
})
/** Reserve an image id for this connection; its renditions then go to PUT /agent/assets/:id/:size.
 * The image stays private to this account until a person approves a proposal that places it. */
machine.post('/uploads', async (c) => {
  const agent = c.get('agent')
  if (agent.mode !== 'propose') return c.json({ error: 'This connection is read-only' }, 403)
  const parsed = z.strictObject({ assetId: z.uuid() }).safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: schemaError(parsed) }, 400)
  const { assetId } = parsed.data, now = Date.now()
  const prior = await c.env.DB.prepare('SELECT credential_id FROM agent_uploads WHERE asset_id=?1').bind(assetId).first<{ credential_id: string }>()
  if (!prior) {
    const recent = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM agent_uploads WHERE credential_id=?1 AND created_at>?2').bind(agent.id, now - DAY).first<{ n: number }>()
    if ((recent?.n ?? 0) >= MAX_UPLOADS_PER_DAY) return c.json({ error: `This connection uploaded ${MAX_UPLOADS_PER_DAY} images today; try again tomorrow` }, 429)
    await c.env.DB.prepare(`INSERT OR IGNORE INTO agent_uploads(asset_id,credential_id,created_at) SELECT ?1,?2,?3
      WHERE NOT EXISTS(SELECT 1 FROM assets WHERE id=?1) AND NOT EXISTS(SELECT 1 FROM sticker_assets WHERE asset_id=?1) AND NOT EXISTS(SELECT 1 FROM clipper_uploads WHERE asset_id=?1)`).bind(assetId, agent.id, now).run()
  }
  const owner = await c.env.DB.prepare('SELECT credential_id FROM agent_uploads WHERE asset_id=?1').bind(assetId).first<{ credential_id: string }>()
  if (owner?.credential_id !== agent.id) return c.json({ error: 'Image identifier already belongs to another upload' }, 409)
  const { results } = await c.env.DB.prepare('SELECT size FROM assets WHERE id=?1').bind(assetId).all<{ size: string }>()
  return c.json({ assetId, stored: results.map((r) => r.size) })
})
machine.put('/assets/:id/:size', async (c) => {
  const owner = await c.env.DB.prepare('SELECT credential_id FROM agent_uploads WHERE asset_id=?1').bind(c.req.param('id')).first<{ credential_id: string }>()
  if (c.get('agent').mode !== 'propose' || owner?.credential_id !== c.get('agent').id) return c.json({ error: 'Reserve this image with POST /api/agent/uploads first' }, 403)
  return putImageAsset(c as unknown as Context<AppEnv>)
})
machine.get('/proposals/:id', async (c) => {
  const p = await c.env.DB.prepare('SELECT id,label,status,created_at,applied_at FROM agent_proposals WHERE id=?1 AND credential_id=?2').bind(c.req.param('id'), c.get('agent').id).first()
  return p ? c.json({ proposal: p }) : c.json({ error: 'Proposal unavailable' }, 404)
})
agents.route('/agent', machine)

async function ownedProposal(c: Context<AgentEnv>): Promise<Proposal | null> {
  return c.env.DB.prepare('SELECT * FROM agent_proposals WHERE id=?1 AND user_id=?2').bind(c.req.param('id'), c.get('user').id).first<Proposal>()
}
function canReviewChanges(access: Access, userId: string, changes: AgentChange[], current: Map<string, RecordObject>): boolean {
  return changes.every((change) => {
    if (change.before && !access.canRead(onBoard(change.before))) return false
    const row = current.get(change.id)
    // Proposal history must not reveal a snapshot after the live object has
    // moved into a private board or a comment has become author-private.
    return !row || ((!row.owner || row.owner === userId) && access.canRead(onBoard(row.object)))
  })
}
agents.get('/agent-proposals', requireUser, async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM agent_proposals WHERE user_id=?1 ORDER BY created_at DESC LIMIT 100').bind(c.get('user').id).all<Proposal>()
  c.header('cache-control', 'no-store')
  // Every open board polls this; most people have no proposals, so skip reading the workspace.
  if (!results.length) return c.json({ proposals: [] })
  const boardId = c.req.query('boardId')
  // Filter by board first: the access check and object re-read below cost D1 rows
  // on every poll, so only pay them for proposals this board would show.
  const parsed = results.map((p) => ({ p, changes: JSON.parse(p.changes) as AgentChange[] }))
    .filter(({ changes }) => !boardId || changes.some((ch) => onBoard(ch.after) === boardId || (ch.before && onBoard(ch.before) === boardId)))
  if (!parsed.length) return c.json({ proposals: [] })
  const a = await loadAccess(c.env.DB, c.get('user')), current = await recordsFor(c.env.DB, parsed.flatMap(({ changes }) => changes.map((ch) => ch.id)))
  const proposals = parsed.flatMap(({ p, changes }) => {
    if (!canReviewChanges(a, c.get('user').id, changes, current)) return []
    return [{ id: p.id, label: p.label, status: p.status, createdAt: p.created_at, appliedAt: p.applied_at, count: changes.length }]
  })
  c.header('cache-control', 'no-store')
  return c.json({ proposals })
})
agents.get('/agent-proposals/:id', requireUser, async (c) => {
  const p = await ownedProposal(c)
  if (!p) return c.json({ error: 'Proposal unavailable' }, 404)
  const changes = JSON.parse(p.changes) as AgentChange[]
  const ids = new Set(changes.flatMap((ch) => [onBoard(ch.after), ...(ch.before ? [onBoard(ch.before)] : [])]))
  const all = new Map([...await recordsFor(c.env.DB, [...ids, ...changes.map((ch) => ch.id)]), ...await recordsFor(c.env.DB, ids, 'board_id')])
  const a = await loadAccess(c.env.DB, c.get('user'))
  if (!canReviewChanges(a, c.get('user').id, changes, all)) return c.json({ error: 'Board or object access was removed' }, 403)
  const before = [...all.values()].filter((r) => ids.has(onBoard(r.object)) && (!r.owner || r.owner === c.get('user').id) && a.canRead(onBoard(r.object))).map((r) => r.object)
  const after = new Map(before.map((o) => [o.id, o]))
  for (const ch of changes) after.set(ch.id, ch.after)
  c.header('cache-control', 'no-store')
  return c.json({ proposal: { id: p.id, label: p.label, status: p.status, changes, createdAt: p.created_at }, before, after: [...after.values()] })
})
agents.post('/agent-proposals/:id/reject', requireUser, async (c) => {
  const p = await ownedProposal(c)
  if (!p) return c.json({ error: 'Proposal unavailable' }, 404)
  await c.env.DB.prepare("UPDATE agent_proposals SET status='rejected' WHERE id=?1 AND status='pending'").bind(p.id).run()
  return c.json({ ok: true })
})

/** All preconditions and writes share one D1 transaction. The guarded status
 * transition is the gate for every subsequent statement; a conflict writes nothing. */
async function applyProposal(c: Context<AgentEnv>, reverse: boolean, attempt = 0): Promise<Response> {
  const db = c.env.DB, p = await ownedProposal(c)
  if (!p) return c.json({ error: 'Proposal unavailable' }, 404)
  const final = reverse ? 'reversed' : 'applied', previous = reverse ? 'applied' : 'pending', transitional = reverse ? 'reversing' : 'applying'
  if (p.status === final) return c.json({ ok: true, status: final })
  if (p.status !== previous) return c.json({ error: 'Proposal is no longer available for this action' }, 409)
  const credential = await db.prepare('SELECT * FROM agent_credentials WHERE id=?1').bind(p.credential_id).first<Credential>()
  if (!credential || (!reverse && (credential.revoked_at || credential.expires_at <= Date.now()))) return c.json({ error: 'The agent connection has expired or was revoked' }, 409)
  const original = JSON.parse(p.changes) as AgentChange[]
  const revisions = JSON.parse(p.applied_revisions ?? '{}') as Record<string, number>
  const now = Date.now()
  const current = await records(db)
  if (reverse && original.some((ch) => !current.get(ch.id) || !sameAgentState(current.get(ch.id)!.object, ch.after))) return c.json({ error: 'Revision conflict: an affected object has newer edits. These changes cannot be reversed safely.' }, 409)
  const changes = reverse ? original.map((ch) => {
    const row = current.get(ch.id)!
    const after = ch.before ?? { ...ch.after, deletedAt: now }
    return { id: ch.id, before: row.object, after: after.kind === 'card' && row.object.kind === 'card' ? { ...after, h: row.object.h } : after, expectedRevision: row.revision ?? revisions[ch.id] }
  }) : original.map((ch) => {
    // A device re-measuring a card's height since the agent read it isn't an
    // edit: approve against the newer revision and keep the newer height.
    const row = current.get(ch.id)
    if (!ch.before || !row || row.revision === ch.expectedRevision || !sameAgentState(row.object, ch.before)) return ch
    const live = row.object
    const after = ch.after.kind === 'card' && live.kind === 'card' && ch.before.kind === 'card' && ch.after.type !== 'area' && ch.after.h === ch.before.h ? { ...ch.after, h: live.h } : ch.after
    return { ...ch, before: live, after, expectedRevision: row.revision }
  })
  if (changes.some((ch) => !SAFE_ID.test(ch.id) || !SAFE_ID.test(String(onBoard(ch.after))))) return c.json({ error: 'Invalid object identifier' }, 409)
  let dependencyGuard = '1'
  // Reversal cannot silently strand content subsequently attached to objects
  // this proposal created or moved.
  if (reverse) {
    const ids = new Set(changes.map((ch) => ch.id))
    const created = new Set(original.filter((ch) => !ch.before).map((ch) => ch.id))
    for (const row of current.values()) {
      const o = row.object
      if (ids.has(o.id) || !active(o)) continue
      const references = o.kind === 'board' ? [o.parentId] : o.kind === 'comment' || o.kind === 'stroke' ? [o.cardId, o.boardId] : o.kind === 'connection' ? [o.from, o.to, o.boardId] : o.kind === 'sticker' ? [o.boardId, o.areaId] : [o.boardId, o.columnId, o.areaId, ...(o.type === 'board' ? [o.content.boardId] : [])]
      if (references.some((id) => id && created.has(id))) return c.json({ error: 'New content depends on this proposal. Move or remove it before reversing.' }, 409)
      if (o.kind === 'comment' && changes.some((ch) => ch.after.kind === 'card' && ch.after.id === o.cardId && ch.after.boardId !== o.boardId)) return c.json({ error: 'New comments were added after this move. Prepare a new proposal to move the card safely.' }, 409)
    }
    if (created.size) {
      // Ordinary new cards need not change access_revision. Recheck new
      // dependencies inside the write transaction so a racing insertion into
      // a created board/column cannot be stranded by this reversal.
      const createdIds = [...created].map((id) => `'${id}'`).join(',')
      const changedIds = [...ids].map((id) => `'${id}'`).join(',')
      const references = ['parentId', 'boardId', 'columnId', 'areaId', 'cardId', 'from', 'to', 'content.boardId']
        .map((key) => `json_extract(data,'$.${key}') IN (${createdIds})`).join(' OR ')
      dependencyGuard = `NOT EXISTS(SELECT 1 FROM objects WHERE id NOT IN (${changedIds}) AND COALESCE(json_extract(data,'$.deletedAt'),0)=0 AND COALESCE(json_extract(data,'$.purged'),0)=0 AND (${references}))`
    }
    const moved = changes.filter((ch) => ch.before?.kind === 'card' && ch.after.kind === 'card' && ch.before.boardId !== ch.after.boardId)
    if (moved.length) {
      const changedIds = [...ids].map((id) => `'${id}'`).join(',')
      const references = moved.map((ch) => `(json_extract(data,'$.cardId')='${ch.id}' AND json_extract(data,'$.boardId')<>'${onBoard(ch.after)}')`).join(' OR ')
      dependencyGuard += ` AND NOT EXISTS(SELECT 1 FROM objects WHERE kind='comment' AND id NOT IN (${changedIds}) AND COALESCE(json_extract(data,'$.deletedAt'),0)=0 AND COALESCE(json_extract(data,'$.purged'),0)=0 AND (${references}))`
    }
  }
  const a = await loadAccess(db, c.get('user'))
  let versions: Map<string, number>
  try { versions = await validateChanges(db, a, credential, c.get('user'), changes) }
  catch (e) { return c.json({ error: e instanceof Error ? e.message : 'Board access changed' }, 403) }
  const guard = changes.map((ch) => ch.expectedRevision === null ? `NOT EXISTS(SELECT 1 FROM objects WHERE id='${ch.id}')` : `EXISTS(SELECT 1 FROM objects WHERE id='${ch.id}' AND seq=${Number(ch.expectedRevision)})`).join(' AND ')
  const gate = `EXISTS(SELECT 1 FROM agent_proposals WHERE id=?1 AND status='${transitional}')`
  const credentialGuard = reverse ? '' : 'AND EXISTS(SELECT 1 FROM agent_credentials WHERE id=?3 AND revoked_at IS NULL AND expires_at>?4)'
  const gateStatement = db.prepare(`UPDATE agent_proposals SET status='${transitional}' WHERE id=?1 AND status='${previous}' AND ${guard} AND ${dependencyGuard} AND (SELECT value FROM counters WHERE name='access_revision')=?2 ${credentialGuard}`)
  const stmts = [reverse ? gateStatement.bind(p.id, Number(a.revision)) : gateStatement.bind(p.id, Number(a.revision), credential.id, now), ...positionWriteGuards(db, a.revision, versions)]
  let accessChanged = false
  const fanned: D1PreparedStatement[] = [], fannedBoards: string[] = []
  for (const ch of changes) {
    const o = ch.after
    // Agents never see or set syncId: a note keeps its live sync group.
    const live = current.get(ch.id)?.object as { kind?: string; syncId?: string | null } | undefined
    if (o.kind === 'card' && o.type === 'note' && live?.kind === 'card' && live.syncId) (o as { syncId?: string | null }).syncId = live.syncId
    let note: Awaited<ReturnType<typeof prepareNote>> | undefined
    if (o.kind === 'card' && o.type === 'note' && !o.purged) {
      note = await prepareNote(db, o.id, o.content.md, undefined, ch.expectedRevision ?? 0)
      stmts.push(db.prepare(`INSERT OR REPLACE INTO note_write_guard(id,revision,object_seq) SELECT ?2,?3,?4 WHERE ${gate}`).bind(p.id, o.id, note.previousRevision, ch.expectedRevision ?? 0))
      // Synced copies get the same merge as an edit in the app, with the same rules.
      const fan = await agentFanOut(db, a, o as unknown as Record<string, unknown>, note.state, new Set(changes.map((x) => x.id)), { gate, gateId: p.id, now, userId: c.get('user').id })
      if (fan?.md != null) { note = { ...note, state: fan.state }; o.content = { ...o.content, md: fan.md }; fanned.push(...fan.stmts); fannedBoards.push(...fan.boards) }
    }
    const owner = ownerFor(o.id, o.kind === 'board' ? null : o.boardId) ?? deletedCommentOwner(o.kind, o as unknown as Record<string, unknown>, ch.before ? { kind: ch.before.kind, author_id: ch.before.kind === 'comment' ? ch.before.authorId : null, deleted_at: ch.before.deletedAt ?? null, purged: ch.before.purged ? 1 : 0 } : undefined, c.get('user').id)
    stmts.push(db.prepare(`UPDATE counters SET value=value+1 WHERE name='seq' AND ${gate}`).bind(p.id))
    stmts.push(db.prepare(`INSERT INTO objects(id,kind,board_id,data,seq,updated_at,updated_by,owner_id) SELECT ?2,?3,?4,?5,(SELECT value FROM counters WHERE name='seq'),?6,?7,?8 WHERE ${gate} ON CONFLICT(id) DO UPDATE SET data=excluded.data,board_id=excluded.board_id,seq=excluded.seq,updated_at=excluded.updated_at,updated_by=excluded.updated_by,owner_id=excluded.owner_id`).bind(p.id, o.id, o.kind, o.kind === 'board' ? null : o.boardId, JSON.stringify(o), now, c.get('user').id, owner))
    if (note) stmts.push(db.prepare(`INSERT INTO note_states(id,state,revision) SELECT ?2,?3,?4 WHERE ${gate} ON CONFLICT(id) DO UPDATE SET state=excluded.state,revision=excluded.revision`).bind(p.id, o.id, note.state, note.revision))
    if (o.kind === 'board') {
      accessChanged = true
      if (!ch.before && !reverse) stmts.push(db.prepare(`INSERT INTO board_access(board_id,owner_id,legacy) SELECT ?2,?3,0 WHERE ${gate}`).bind(p.id, o.id, c.get('user').id))
    }
    if ((ch.before && ch.before.kind !== 'board' && o.kind !== 'board' && ch.before.boardId !== o.boardId) || o.kind === 'comment') accessChanged = true
  }
  stmts.push(...fanned)
  if (accessChanged) stmts.push(db.prepare(`UPDATE counters SET value=value+1 WHERE name='access_revision' AND ${gate}`).bind(p.id))
  // Capture resulting revisions inside the same transaction for safe reversal.
  stmts.push(db.prepare(`UPDATE agent_proposals SET status='${final}',applied_at=?2,applied_revisions=(SELECT json_group_object(id,seq) FROM objects WHERE id IN (${changes.map((ch) => `'${ch.id}'`).join(',')})) WHERE id=?1 AND status='${transitional}'`).bind(p.id, now))
  let result: D1Result[]
  try { result = await db.batch(stmts) } catch (error) {
    if (String(error).includes('Access changed')) {
      if (attempt < 2) return applyProposal(c, reverse, attempt + 1)
      return c.json({ error: 'Area or layout changed. Refresh the proposal and retry.' }, 409)
    }
    if (String(error).includes('Note changed')) return c.json({ error: 'Revision conflict: the note changed. Prepare a new proposal.' }, 409)
    throw error
  }
  if (!result[0].meta.changes) {
    const latest = await db.prepare('SELECT status FROM agent_proposals WHERE id=?1').bind(p.id).first<{ status: string }>()
    if (latest?.status === final) return c.json({ ok: true, status: final })
    // Unrelated access changes can race this short transaction. Revalidate all
    // permissions and the original proposal revisions; never relax the guard.
    if (latest?.status === previous && attempt < 2) return applyProposal(c, reverse, attempt + 1)
    return c.json({ error: 'Revision conflict: the board changed after this proposal. Ask the agent to read it and prepare a new proposal.' }, 409)
  }
  await notifyRooms(c.env, [...changes.flatMap((ch) => [onBoard(ch.after), ...(ch.before ? [onBoard(ch.before)] : [])]), ...fannedBoards])
  return c.json({ ok: true, status: final, count: changes.length })
}
agents.post('/agent-proposals/:id/approve', requireUser, (c) => applyProposal(c, false))
agents.post('/agent-proposals/:id/reverse', requireUser, (c) => applyProposal(c, true))
import { prepareNote } from './notes.ts'
import { agentFanOut } from './synced.ts'
import { putImageAsset } from './assets.ts'
import { notifyRooms } from './realtime.ts'
