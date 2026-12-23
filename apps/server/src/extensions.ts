import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { extensionPermissions, type ExtensionPermission } from '@doggynote/core'
import type { AppEnv, Env } from './env.ts'
import { requireAdmin, requireUser } from './auth.ts'
import { randomToken, sha256Hex } from './crypto.ts'
import { codeKey, onKey, serveExtension } from './extensionPage.ts'

// Publishing extensions (docs/extensions-prototype.md). Their pages are served by a Worker of
// their own (extensionHost.ts), never from this address.

/** Off until EXTENSIONS_URL is set. Local test servers also have the built-in test pages. */
export const extensionsOn = (env: Pick<Env, 'EXTENSIONS_URL' | 'DEV_DIAG'>) => !!env.EXTENSIONS_URL || env.DEV_DIAG === '1'

export const MAX_CODE = 1024 * 1024
const MAX_EACH = 20
/** Versions kept to go back to. */
const KEEP = 20
const KEY_DAYS = 365
const ID = /^[a-z][a-z0-9-]{1,39}$/

type Row = { id: string; owner_id: string | null; name: string; height: number; live_version: number; approved_at: number | null; off_at: number | null; created_at: number; allowed: string }

export const extensions = new Hono<AppEnv>()

const enabled: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.env.EXTENSIONS_URL) return c.json({ error: 'Extensions are turned off on this server' }, 404)
  c.header('cache-control', 'no-store')
  await next()
}
const find = (c: Context<AppEnv>, id: string) => c.env.DB.prepare('SELECT * FROM extensions WHERE id=?1').bind(id).first<Row>()
const running = (r: Row) => !!r.approved_at && !r.off_at
const listed = (json: string | null | undefined): ExtensionPermission[] => { try { return extensionPermissions(JSON.parse(json ?? '[]')) ?? [] } catch { return [] } }
/** What it can do now: what its live version asks for and an admin allowed. */
const granted = (r: Row, asks: string | null | undefined, env: Pick<Env, 'VAPID_KEY'>) => listed(asks).filter((p) => listed(r.allowed).includes(p) && (p !== 'notify' || !!env.VAPID_KEY))
/** Whether this extension is running and may do this. */
export async function extensionMay(env: Env, id: string, permission: ExtensionPermission): Promise<{ name: string } | null> {
  if (!env.EXTENSIONS_URL) return null
  const row = await env.DB.prepare('SELECT e.*, v.permissions FROM extensions e JOIN extension_versions v ON v.extension_id=e.id AND v.version=e.live_version WHERE e.id=?1').bind(id).first<Row & { permissions: string }>()
  return row && running(row) && granted(row, row.permissions, env).includes(permission) ? { name: row.name } : null
}
const state = (r: Row) => (r.off_at ? 'off' : r.approved_at ? 'on' : 'waiting')

/** What this person can add to a board, plus everything about the extensions they look after. */
extensions.get('/extensions', requireUser, async (c) => {
  c.header('cache-control', 'no-store')
  const base = c.env.EXTENSIONS_URL
  if (!base) return c.json({ enabled: false, extensions: [], key: null })
  const me = c.get('user')
  const [{ results: rows }, { results: versions }, key, { results: following }] = await Promise.all([
    c.env.DB.prepare('SELECT e.*, u.username FROM extensions e LEFT JOIN users u ON u.id=e.owner_id ORDER BY e.name').all<Row & { username: string | null }>(),
    c.env.DB.prepare('SELECT extension_id, version, hash, size, created_at, permissions FROM extension_versions ORDER BY version DESC').all<{ extension_id: string; version: number; hash: string; size: number; created_at: number; permissions: string }>(),
    c.env.DB.prepare('SELECT created_at, expires_at, last_used_at FROM extension_keys WHERE user_id=?1').bind(me.id).first<{ created_at: number; expires_at: number; last_used_at: number | null }>(),
    c.env.DB.prepare('SELECT card_id FROM extension_followers WHERE user_id=?1').bind(me.id).all<{ card_id: string }>(),
  ])
  const list = rows.flatMap((r) => {
    const own = versions.filter((v) => v.extension_id === r.id), live = own.find((v) => v.version === r.live_version)
    const mine = r.owner_id === me.id
    if (!running(r) && !mine && !me.isAdmin) return []
    const can = running(r) ? granted(r, live?.permissions, c.env) : [], asks = listed(live?.permissions)
    return [{
      id: r.id, name: r.name, height: r.height, url: running(r) && live ? `${base}/x/${r.id}/${live.hash}` : null,
      ...(can.length && { can }),
      ...((mine || me.isAdmin) && { state: state(r), mine, owner: r.username, version: r.live_version, ...(asks.length && { asks, allowed: listed(r.allowed) }), versions: own.map((v) => ({ version: v.version, size: v.size, createdAt: v.created_at })) }),
    }]
  })
  return c.json({ enabled: true, extensions: list, key: key && { createdAt: key.created_at, expiresAt: key.expires_at, lastUsedAt: key.last_used_at }, following: following.map((f) => f.card_id) })
})

/** Making a key replaces the one before it, so a lost key stops working. */
extensions.post('/extension-key', requireUser, enabled, async (c) => {
  const token = `dn_ext_${randomToken()}`, now = Date.now(), expiresAt = now + KEY_DAYS * 86_400_000
  await c.env.DB.prepare(`INSERT INTO extension_keys (user_id,token_hash,created_at,expires_at) VALUES (?1,?2,?3,?4)
    ON CONFLICT(user_id) DO UPDATE SET token_hash=excluded.token_hash, created_at=excluded.created_at, expires_at=excluded.expires_at, last_used_at=NULL`)
    .bind(c.get('user').id, await sha256Hex(token), now, expiresAt).run()
  return c.json({ token, expiresAt }, 201)
})
extensions.delete('/extension-key', requireUser, enabled, async (c) => {
  await c.env.DB.prepare('DELETE FROM extension_keys WHERE user_id=?1').bind(c.get('user').id).run()
  return c.json({ ok: true })
})

/** Publish a version, with a publish key (packages/extension-kit/publish.mjs). */
extensions.post('/extensions/:id/versions', enabled, async (c) => {
  const token = c.req.header('authorization')?.match(/^Bearer (dn_ext_\S+)$/)?.[1]
  const now = Date.now()
  const who = token && await c.env.DB.prepare('UPDATE extension_keys SET last_used_at=?2 WHERE token_hash=?1 AND expires_at>?2 RETURNING user_id').bind(await sha256Hex(token), now).first<{ user_id: string }>()
  if (!who) return c.json({ error: 'That publish key is wrong, replaced or expired. Make a new one in DoggyNote: Account, then Extensions.' }, 401)
  const id = c.req.param('id')
  if (!ID.test(id)) return c.json({ error: 'The id needs 2 to 40 small letters, digits or dashes, starting with a letter' }, 400)
  if (Number(c.req.header('content-length') ?? 0) > MAX_CODE * 2) return c.json({ error: 'The code can be 1 MB at most' }, 413)
  const body = await c.req.json<{ name?: unknown; height?: unknown; code?: unknown; permissions?: unknown }>().catch(() => null)
  const name = typeof body?.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 60 || /[\p{Cc}]/u.test(name)) return c.json({ error: 'The name needs 1 to 60 characters on one line' }, 400)
  const height = body?.height ?? 160
  if (typeof height !== 'number' || !Number.isInteger(height) || height < 60 || height > 800) return c.json({ error: 'The height needs to be a whole number from 60 to 800' }, 400)
  const asks = extensionPermissions(body?.permissions ?? [])
  if (!asks) return c.json({ error: 'permissions can list "name" and "notify"' }, 400)
  if (typeof body?.code !== 'string' || !body.code.trim()) return c.json({ error: 'There is no code to publish' }, 400)
  const bytes = new TextEncoder().encode(body.code)
  if (bytes.length > MAX_CODE) return c.json({ error: 'The code can be 1 MB at most' }, 413)

  const old = await find(c, id)
  if (old && old.owner_id !== who.user_id) return c.json({ error: 'Someone else already uses that id. Choose another.' }, 403)
  if (!old && ((await c.env.DB.prepare('SELECT COUNT(*) AS n FROM extensions WHERE owner_id=?1').bind(who.user_id).first<{ n: number }>())?.n ?? 0) >= MAX_EACH) return c.json({ error: `You can have ${MAX_EACH} extensions at most` }, 400)
  const hash = await sha256Hex(body.code)
  await c.env.BUCKET.put(codeKey(id, hash), bytes)
  const mine = 'FROM extensions WHERE id=?1 AND owner_id=?2'
  const latest = '(SELECT MAX(version) FROM extension_versions WHERE extension_id=?1)'
  await c.env.DB.batch([
    c.env.DB.prepare(`INSERT INTO extensions (id,owner_id,name,height,created_at) VALUES (?1,?2,?3,?4,?5)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, height=excluded.height WHERE extensions.owner_id=excluded.owner_id`).bind(id, who.user_id, name, height, now),
    // Publishing the code that's already live changes nothing.
    c.env.DB.prepare(`INSERT INTO extension_versions (extension_id,version,hash,size,created_at,permissions) SELECT id, COALESCE(${latest},0)+1, ?3, ?4, ?5, ?6 ${mine}
      AND NOT EXISTS (SELECT 1 FROM extension_versions v WHERE v.extension_id=extensions.id AND v.version=extensions.live_version AND v.hash=?3 AND v.permissions=?6)`).bind(id, who.user_id, hash, bytes.length, now, JSON.stringify(asks)),
    c.env.DB.prepare(`UPDATE extensions SET live_version=(SELECT MAX(version) FROM extension_versions WHERE extension_id=?1 AND hash=?3 AND permissions=?4) WHERE id=?1 AND owner_id=?2`).bind(id, who.user_id, hash, JSON.stringify(asks)),
  ])
  const row = await find(c, id)
  if (!row || row.owner_id !== who.user_id) return c.json({ error: 'Someone else already uses that id. Choose another.' }, 403)
  await prune(c.env, id, row.live_version)
  // Live already, but without anything new it asks for.
  const waiting = asks.filter((p) => !listed(row.allowed).includes(p))
  return c.json({ id, version: row.live_version, state: state(row), ...(row.approved_at && waiting.length && { waiting }) }, 201)
})

async function prune(env: Env, id: string, live: number) {
  const { results } = await env.DB.prepare('SELECT version, hash FROM extension_versions WHERE extension_id=?1 ORDER BY version DESC').bind(id).all<{ version: number; hash: string }>()
  const gone = results.slice(KEEP).filter((v) => v.version !== live), kept = new Set(results.filter((v) => !gone.includes(v)).map((v) => v.hash))
  if (!gone.length) return
  await env.DB.batch(gone.map((v) => env.DB.prepare('DELETE FROM extension_versions WHERE extension_id=?1 AND version=?2').bind(id, v.version)))
  await env.BUCKET.delete(gone.filter((v) => !kept.has(v.hash)).map((v) => codeKey(id, v.hash))).catch(() => console.warn('[extensions] cleanup_failed'))
}

/**
 * Approve it once, or turn it back on. Later versions then go live by themselves.
 * `allow` is what the admin was shown it asks for, so something added since isn't allowed unseen.
 */
extensions.post('/extensions/:id/on', requireUser, enabled, requireAdmin, async (c) => {
  const row = await find(c, c.req.param('id'))
  if (!row) return c.json({ error: 'Extension not found' }, 404)
  const { allow } = await c.req.json<{ allow?: unknown }>().catch(() => ({ allow: undefined })), allowed = allow === undefined ? null : extensionPermissions(allow)
  if (allow !== undefined && !allowed) return c.json({ error: 'Unknown permission' }, 400)
  await c.env.BUCKET.put(onKey(row.id), 'on')
  await c.env.DB.prepare('UPDATE extensions SET approved_at=COALESCE(approved_at,?2), off_at=NULL, allowed=COALESCE(?3,allowed) WHERE id=?1').bind(row.id, Date.now(), allowed && JSON.stringify(allowed)).run()
  return c.json({ ok: true })
})
/** Stops it for everyone: the separate address refuses its page at once. */
extensions.post('/extensions/:id/off', requireUser, enabled, requireAdmin, async (c) => {
  const row = await find(c, c.req.param('id'))
  if (!row) return c.json({ error: 'Extension not found' }, 404)
  await c.env.BUCKET.delete(onKey(row.id))
  await c.env.DB.prepare('UPDATE extensions SET off_at=?2 WHERE id=?1').bind(row.id, Date.now()).run()
  return c.json({ ok: true })
})
/** Go back to an earlier version (or forward again). The next one published goes live as usual. */
extensions.post('/extensions/:id/live', requireUser, enabled, async (c) => {
  const row = await find(c, c.req.param('id')), me = c.get('user')
  if (!row || (row.owner_id !== me.id && !me.isAdmin)) return c.json({ error: 'Extension not found' }, 404)
  const { version } = await c.req.json<{ version?: unknown }>().catch(() => ({ version: undefined }))
  const done = typeof version === 'number' && await c.env.DB.prepare('UPDATE extensions SET live_version=?2 WHERE id=?1 AND EXISTS (SELECT 1 FROM extension_versions WHERE extension_id=?1 AND version=?2) RETURNING id').bind(row.id, version).first()
  if (!done) return c.json({ error: 'That version is gone' }, 404)
  return c.json({ ok: true })
})

// Test servers only: stands in for the Worker with an address of its own.
// Playwright adds a header to every request, so there Chrome asks before it loads the script.
extensions.options('/x/:id/:file', (c) => c.body(null, 204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }))
extensions.get('/x/:id/:file', async (c) => (c.env.DEV_DIAG === '1' ? serveExtension(c.env.BUCKET, new URL(c.req.url)) : c.json({ error: 'Not found' }, 404)))
