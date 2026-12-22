import { isPersonColor, normalizeDisplayName } from '@doggynote/core'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import type { AppEnv, User } from './env.ts'
import { hashPassword, randomToken, sha256Hex, verifyPassword } from './crypto.ts'

export const SESSION_COOKIE = 'dn_session'
const SESSION_DAYS = 90
const DAY = 86_400_000

type UserRow = { id: string; username: string; display_name?: string | null; pw_hash: string; is_admin: number; avatar_id?: string | null; person_color?: User['personColor'] }

const toUser = (r: { id: string; username: string; display_name?: string | null; is_admin: number; avatar_id?: string | null; person_color?: User['personColor'] }): User => ({ id: r.id, username: r.username, displayName: r.display_name ?? null, isAdmin: !!r.is_admin, avatarId: r.avatar_id ?? null, personColor: r.person_color ?? null })

function tokenFrom(c: Context<AppEnv>): string | null {
  const h = c.req.header('authorization')
  if (h?.startsWith('Bearer ')) return h.slice(7).trim() || null
  return getCookie(c, SESSION_COOKIE) ?? null
}

/** The signed-in user for this request (cookie or bearer), or null. Reads D1 every time. */
export async function sessionUser(c: Context<AppEnv>): Promise<{ user: User; hash: string } | null> {
  const token = tokenFrom(c)
  if (!token) return null
  const hash = await sha256Hex(token)
  const row = await c.env.DB.prepare(
    `SELECT u.id, u.username, u.display_name, u.is_admin, u.avatar_id, u.person_color FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?1 AND s.expires_at > ?2`,
  )
    .bind(hash, Date.now())
    .first<{ id: string; username: string; display_name?: string | null; is_admin: number; avatar_id?: string | null; person_color?: User['personColor'] }>()
  return row ? { user: toUser(row), hash } : null
}

/** Session gate: cookie (browser) or bearer token (desktop app). Read from D1 every request so logout/revoke is immediate. */
export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!tokenFrom(c)) return c.json({ error: 'Not signed in' }, 401)
  const s = await sessionUser(c)
  if (!s) return c.json({ error: 'Session expired' }, 401)
  const expected = c.req.header('x-doggynote-account')
  if (expected !== undefined && expected !== s.user.id) {
    c.header('cache-control', 'no-store')
    return c.json({ error: 'The signed-in account changed. Reopen this account to continue.', reason: 'account_changed' }, 401)
  }
  c.set('user', s.user)
  c.set('sessionHash', s.hash)
  await next()
}

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get('user')?.isAdmin) return c.json({ error: 'Admins only' }, 403)
  await next()
}

export const validUsername = (u: unknown): u is string => typeof u === 'string' && /^[a-zA-Z0-9_.-]{2,32}$/.test(u)
export const validPassword = (p: unknown): p is string => typeof p === 'string' && p.length >= 8 && p.length <= 200


/** Shared by login and invitation signup. Raw session secrets never enter D1. */
export async function establishSession(c: Context<AppEnv>, user: User, bearer = false, context: { boardId?: string } = {}) {
  const token = randomToken()
  const now = Date.now()
  await c.env.DB.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(await sha256Hex(token), user.id, now, now + SESSION_DAYS * DAY, (c.req.header('user-agent') ?? '').slice(0, 200)).run()
  setCookie(c, SESSION_COOKIE, token, { httpOnly: true, secure: new URL(c.req.url).protocol === 'https:', sameSite: 'Lax', path: '/', maxAge: SESSION_DAYS * 86400 })
  return c.json({ user, ...context, ...(bearer ? { token } : {}) })
}

export const auth = new Hono<AppEnv>()

// Password guessing is throttled per username and per address. The limit is
// checked before the password, so a right guess during a lockout still fails.
export const LOGIN_WINDOW = 15 * 60_000
export const LOGIN_LIMITS = { user: 10, ip: 50 }

function loginKeys(c: Context<AppEnv>, username: string): { user: string; ip: string | null } {
  const ip = c.req.header('cf-connecting-ip')
  return { user: `user:${username.toLowerCase()}`, ip: ip ? `ip:${ip}` : null }
}

async function loginLocked(db: D1Database, keys: { user: string; ip: string | null }, now: number): Promise<boolean> {
  const row = await db.prepare(`SELECT
      (SELECT COUNT(*) FROM login_failures WHERE key = ?1 AND at > ?3) AS user_failures,
      (SELECT COUNT(*) FROM login_failures WHERE key = ?2 AND at > ?3) AS ip_failures`)
    .bind(keys.user, keys.ip ?? '', now - LOGIN_WINDOW).first<{ user_failures: number; ip_failures: number }>()
  return (row?.user_failures ?? 0) >= LOGIN_LIMITS.user || (!!keys.ip && (row?.ip_failures ?? 0) >= LOGIN_LIMITS.ip)
}

auth.post('/login', async (c) => {
  const body = await c.req.json<{ username?: unknown; password?: unknown; bearer?: unknown }>().catch(() => ({}) as Record<string, unknown>)
  const { username, password } = body
  if (typeof username !== 'string' || typeof password !== 'string') return c.json({ error: 'Username and password required' }, 400)
  const db = c.env.DB
  const now = Date.now()
  const keys = loginKeys(c, username.slice(0, 64))
  if (await loginLocked(db, keys, now)) return c.json({ error: 'Too many sign-in attempts. Try again in 15 minutes.' }, 429)
  const row = await db.prepare('SELECT id, username, display_name, pw_hash, is_admin, avatar_id, person_color FROM users WHERE username = ?1').bind(username).first<UserRow>()
  // Verify against a dummy hash when the user doesn't exist so timing doesn't reveal usernames.
  const ok = await verifyPassword(password, row?.pw_hash ?? 'pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
  if (!row || !ok) {
    await db.batch([
      db.prepare('DELETE FROM login_failures WHERE at < ?1').bind(now - DAY),
      ...[keys.user, keys.ip].filter((k): k is string => !!k).map((k) => db.prepare('INSERT INTO login_failures (key, at) VALUES (?1, ?2)').bind(k, now)),
    ])
    return c.json({ error: 'Wrong username or password' }, 401)
  }
  await db.prepare('DELETE FROM login_failures WHERE key = ?1').bind(keys.user).run()
  return establishSession(c, toUser(row), body.bearer === true)
})

// Legacy logout also clears an expired cookie. An account-bound editor must
// first verify whose session it is about to revoke.
auth.post('/logout', async (c, next) => {
  if (c.req.header('x-doggynote-account') !== undefined) return requireUser(c, next)
  await next()
}, async (c) => {
  const token = tokenFrom(c)
  if (token) await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?1').bind(await sha256Hex(token)).run()
  // A delayed expiry response must not clear a newer login in another tab.
  // Revoking the matched session makes its existing cookie unusable.
  if (c.req.header('x-doggynote-account') === undefined) deleteCookie(c, SESSION_COOKIE, { path: '/' })
  return c.json({ ok: true })
})

export const users = new Hono<AppEnv>()

users.get('/me', (c) => { c.header('cache-control', 'no-store'); return c.json({ user: c.get('user') }) })

users.patch('/me/profile', async (c) => {
  const body: unknown = await c.req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body) || !('displayName' in body || 'personColor' in body)) return c.json({ error: 'Profile change required' }, 400)
  const hasName = 'displayName' in body
  const displayName = hasName ? normalizeDisplayName(body.displayName) : null
  if (displayName === undefined) return c.json({ error: 'Display name must be a single line of up to 64 characters.' }, 400)
  const hasColor = 'personColor' in body
  const color = hasColor ? body.personColor : null
  if (color !== null && !isPersonColor(color)) return c.json({ error: 'Choose a listed collaboration colour.' }, 400)
  const row = await c.env.DB.prepare(`UPDATE users SET display_name=CASE WHEN ?1 THEN ?2 ELSE display_name END,
    person_color=CASE WHEN ?3 THEN ?4 ELSE person_color END WHERE id=?5 RETURNING id,username,display_name,is_admin,avatar_id,person_color`)
    .bind(Number(hasName), displayName, Number(hasColor), color, c.get('user').id).first<Parameters<typeof toUser>[0]>()
  if (!row) return c.json({ error: 'Account unavailable' }, 404)
  c.header('cache-control', 'no-store')
  return c.json({ user: toUser(row) })
})

users.post('/me/password', async (c) => {
  const { current, next } = await c.req.json<{ current?: unknown; next?: unknown }>().catch(() => ({}) as Record<string, unknown>)
  if (typeof current !== 'string' || !validPassword(next)) return c.json({ error: 'New password must be at least 8 characters' }, 400)
  const user = c.get('user')
  const row = await c.env.DB.prepare('SELECT pw_hash FROM users WHERE id = ?1').bind(user.id).first<{ pw_hash: string }>()
  if (!row || !(await verifyPassword(current, row.pw_hash))) return c.json({ error: 'Current password is wrong' }, 401)
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE users SET pw_hash = ?1 WHERE id = ?2').bind(await hashPassword(next), user.id),
    // Sign out every other device.
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1 AND token_hash != ?2').bind(user.id, c.get('sessionHash')),
    c.env.DB.prepare('UPDATE agent_credentials SET revoked_at = ?1 WHERE user_id = ?2').bind(Date.now(), user.id),
    c.env.DB.prepare('UPDATE clipper_credentials SET revoked_at = ?1 WHERE user_id = ?2').bind(Date.now(), user.id),
    c.env.DB.prepare('DELETE FROM clipper_codes WHERE user_id = ?1').bind(user.id),
    c.env.DB.prepare('DELETE FROM extension_keys WHERE user_id = ?1').bind(user.id),
  ])
  return c.json({ ok: true })
})

users.get('/users', requireAdmin, async (c) => {
  const { results } = await c.env.DB.prepare('SELECT id, username, display_name, is_admin, avatar_id, created_at FROM users ORDER BY created_at').all<{
    id: string
    username: string
    is_admin: number
    created_at: number
  }>()
  return c.json({ users: results.map((r) => ({ ...toUser(r), createdAt: r.created_at })) })
})

users.post('/users', requireAdmin, async (c) => {
  const { username, password, isAdmin } = await c.req.json<{ username?: unknown; password?: unknown; isAdmin?: unknown }>().catch(() => ({}) as Record<string, unknown>)
  if (!validUsername(username)) return c.json({ error: 'Username: 2–32 letters, numbers, . _ -' }, 400)
  if (!validPassword(password)) return c.json({ error: 'Password must be at least 8 characters' }, 400)
  const id = crypto.randomUUID()
  try {
    await c.env.DB.prepare('INSERT INTO users (id, username, pw_hash, is_admin, created_at) VALUES (?1, ?2, ?3, ?4, ?5)')
      .bind(id, username, await hashPassword(password), isAdmin === true ? 1 : 0, Date.now())
      .run()
  } catch (e) {
    if (String(e).includes('UNIQUE')) return c.json({ error: 'That username is taken' }, 409)
    throw e
  }
  return c.json({ user: { id, username, isAdmin: isAdmin === true } }, 201)
})

users.delete('/users/:id', requireAdmin, async (c) => {
  const id = c.req.param('id')
  if (id === c.get('user').id) return c.json({ error: "You can't remove yourself" }, 400)
  const target = await c.env.DB.prepare('SELECT is_admin, avatar_id FROM users WHERE id = ?1').bind(id).first<{ is_admin: number; avatar_id?: string | null; person_color?: User['personColor'] }>()
  if (!target) return c.json({ error: 'Person not found' }, 404)
  if (target.is_admin) {
    const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1').first<{ n: number }>()
    if ((count?.n ?? 0) <= 1) return c.json({ error: 'Cannot remove the final admin' }, 400)
  }
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(id),
    c.env.DB.prepare('DELETE FROM users WHERE id = ?1').bind(id),
  ])
  if (target.avatar_id) await c.env.BUCKET.delete(`avatars/${target.avatar_id}.png`).catch(() => console.warn('[avatar] cleanup_failed'))
  return c.json({ ok: true })
})

// Invitation and recovery links carry a high-entropy secret; only its hash is stored.
type AccountLink = {
  id: string; kind: 'invite' | 'recovery'; user_id: string | null; expires_at: number;
  revoked_at: number | null; used_at: number | null; username?: string
}
const linkError = 'This link has expired, was revoked, or has already been used.'
const activeLink = async (c: Context<AppEnv>, token: string, kind: AccountLink['kind']) => {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null
  return c.env.DB.prepare(`SELECT l.*, u.username FROM account_links l LEFT JOIN users u ON u.id = l.user_id
    WHERE l.token_hash = ?1 AND l.kind = ?2 AND l.expires_at > ?3 AND l.revoked_at IS NULL AND l.used_at IS NULL`)
    .bind(await sha256Hex(token), kind, Date.now()).first<AccountLink>()
}

for (const kind of ['invite', 'recovery'] as const) {
  auth.get(`/${kind}/:token`, async (c) => {
    c.header('cache-control', 'no-store')
    const link = await activeLink(c, c.req.param('token'), kind)
    if (!link) return c.json({ error: linkError }, 410)
    return c.json({ kind, expiresAt: link.expires_at, ...(kind === 'recovery' ? { username: link.username } : {}) })
  })
}

auth.post('/signup', async (c) => {
  const body = await c.req.json<{ token?: unknown; boardToken?: unknown; username?: unknown; displayName?: unknown; password?: unknown; bearer?: unknown }>().catch(() => ({} as Record<string, unknown>))
  if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ error: 'Account details required' }, 400)
  const displayName = normalizeDisplayName(body.displayName === undefined ? null : body.displayName)
  if (displayName === undefined) return c.json({ error: 'Display name must be a single line of up to 64 characters.' }, 400)
  if (!validUsername(body.username)) return c.json({ error: 'Username: 2–32 letters, numbers, . _ -' }, 400)
  if (!validPassword(body.password)) return c.json({ error: 'Password must be 8–200 characters' }, 400)
  const id = crypto.randomUUID()
  const now = Date.now()
  const passwordHash = await hashPassword(body.password)
  const token = typeof body.token === 'string' ? body.token : ''
  const boardToken = typeof body.boardToken === 'string' ? body.boardToken : ''
  let boardId: string | undefined
  let statements: D1PreparedStatement[]
  if (token) {
    if (!(await activeLink(c, token, 'invite'))) return c.json({ error: linkError }, 410)
    const tokenHash = await sha256Hex(token)
    statements = [
      c.env.DB.prepare(`INSERT INTO users (id, username, pw_hash, is_admin, created_at, display_name)
        SELECT ?1, ?2, ?3, 0, ?4, ?6 FROM account_links
        WHERE token_hash = ?5 AND kind = 'invite' AND expires_at > ?4 AND revoked_at IS NULL AND used_at IS NULL`)
        .bind(id, body.username, passwordHash, now, tokenHash, displayName),
      c.env.DB.prepare(`UPDATE account_links SET used_at = ?1, redeemed_by = ?2 WHERE token_hash = ?3 AND EXISTS (SELECT 1 FROM users WHERE id = ?2)`)
        .bind(now, id, tokenHash),
    ]
  } else if (boardToken) {
    const { validateBoardSignup, boardSignupStatements } = await import('./shares.ts')
    const board = await validateBoardSignup(c.env.DB, boardToken)
    if (!board) return c.json({ error: 'This board link does not allow signup or is no longer available.' }, 410)
    boardId = board.boardId
    try {
      statements = [c.env.DB.prepare(`INSERT INTO users (id, username, pw_hash, is_admin, created_at, display_name) VALUES (?1, ?2, ?3, 0, ?4, ?5)`).bind(id, body.username, passwordHash, now, displayName),
        ...await boardSignupStatements(c.env.DB, boardToken, id)]
    } catch (e) {
      if (String(e).includes('Board invitation is unavailable')) return c.json({ error: 'This board invitation is no longer available.' }, 410)
      throw e
    }
  } else return c.json({ error: 'An invitation is required to create an account.' }, 400)
  try {
    const result = await c.env.DB.batch(statements)
    if (!result[0]?.meta.changes) return c.json({ error: linkError }, 410)
  } catch (e) {
    if (String(e).includes('UNIQUE')) return c.json({ error: 'That username is taken' }, 409)
    if (String(e).includes('Board invitation is unavailable')) return c.json({ error: 'This board invitation is no longer available.' }, 410)
    throw e
  }
  // Navigation context is returned by the server; it never grants access itself.
  return establishSession(c, { id, username: body.username, displayName, isAdmin: false }, body.bearer === true, { ...(boardId ? { boardId } : {}) })
})

auth.post('/reset', async (c) => {
  const body = await c.req.json<{ token?: unknown; password?: unknown }>().catch(() => ({} as Record<string, unknown>))
  if (typeof body.token !== 'string' || !validPassword(body.password)) return c.json({ error: 'Password must be 8–200 characters' }, 400)
  const link = await activeLink(c, body.token, 'recovery')
  if (!link?.user_id) return c.json({ error: linkError }, 410)
  const currentSession = await sessionUser(c)
  const redemption = crypto.randomUUID()
  const now = Date.now()
  const tokenHash = await sha256Hex(body.token)
  const guard = `EXISTS (SELECT 1 FROM account_links WHERE token_hash = ?3 AND redemption_id = ?4)`
  const result = await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE account_links SET used_at = ?1, redemption_id = ?2 WHERE token_hash = ?3 AND kind = 'recovery' AND expires_at > ?1 AND used_at IS NULL AND revoked_at IS NULL`)
      .bind(now, redemption, tokenHash),
    c.env.DB.prepare(`UPDATE users SET pw_hash = ?1 WHERE id = ?2 AND ${guard}`).bind(await hashPassword(body.password), link.user_id, tokenHash, redemption),
    c.env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?2 AND ?1 IS NOT NULL AND ${guard}`).bind(now, link.user_id, tokenHash, redemption),
    c.env.DB.prepare(`UPDATE agent_credentials SET revoked_at = ?1 WHERE user_id = ?2 AND ${guard}`).bind(now, link.user_id, tokenHash, redemption),
    c.env.DB.prepare(`UPDATE clipper_credentials SET revoked_at = ?1 WHERE user_id = ?2 AND ${guard}`).bind(now, link.user_id, tokenHash, redemption),
    c.env.DB.prepare(`DELETE FROM clipper_codes WHERE user_id = ?2 AND ?1 IS NOT NULL AND ${guard}`).bind(now, link.user_id, tokenHash, redemption),
    c.env.DB.prepare(`DELETE FROM extension_keys WHERE user_id = ?2 AND ?1 IS NOT NULL AND ${guard}`).bind(now, link.user_id, tokenHash, redemption),
    c.env.DB.prepare(`UPDATE account_links SET revoked_at = ?1 WHERE user_id = ?2 AND kind = 'recovery' AND used_at IS NULL AND ${guard}`).bind(now, link.user_id, tokenHash, redemption),
  ])
  if (!result[0]?.meta.changes) return c.json({ error: linkError }, 410)
  if (currentSession?.user.id === link.user_id) deleteCookie(c, SESSION_COOKIE, { path: '/' })
  return c.json({ ok: true })
})

users.get('/admin/invites', requireAdmin, async (c) => {
  c.header('cache-control', 'no-store')
  const { results } = await c.env.DB.prepare(`SELECT l.id, l.created_at AS createdAt, l.expires_at AS expiresAt, l.revoked_at AS revokedAt,
    l.used_at AS usedAt, u.username AS acceptedBy FROM account_links l LEFT JOIN users u ON u.id = l.redeemed_by
    WHERE l.kind = 'invite' ORDER BY l.created_at DESC LIMIT 100`).all()
  return c.json({ invitations: results })
})

users.post('/admin/invites', requireAdmin, async (c) => {
  const token = randomToken()
  const id = crypto.randomUUID()
  const now = Date.now()
  const expiresAt = now + 7 * DAY
  await c.env.DB.prepare(`INSERT INTO account_links (id, token_hash, kind, created_by, created_at, expires_at) VALUES (?1, ?2, 'invite', ?3, ?4, ?5)`)
    .bind(id, await sha256Hex(token), c.get('user').id, now, expiresAt).run()
  return c.json({ invitation: { id, createdAt: now, expiresAt }, url: `${new URL(c.req.url).origin}/signup/${token}` }, 201)
})

users.delete('/admin/invites/:id', requireAdmin, async (c) => {
  await c.env.DB.prepare(`UPDATE account_links SET revoked_at = ?1 WHERE id = ?2 AND kind = 'invite' AND used_at IS NULL`).bind(Date.now(), c.req.param('id')).run()
  return c.json({ ok: true })
})

users.post('/users/:id/recovery', requireAdmin, async (c) => {
  const id = c.req.param('id')
  if (!(await c.env.DB.prepare('SELECT id FROM users WHERE id = ?1').bind(id).first())) return c.json({ error: 'Person not found' }, 404)
  const now = Date.now()
  const token = randomToken()
  const expiresAt = now + 3_600_000
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE account_links SET revoked_at = ?1 WHERE user_id = ?2 AND kind = 'recovery' AND used_at IS NULL`).bind(now, id),
    c.env.DB.prepare(`INSERT INTO account_links (id, token_hash, kind, user_id, created_by, created_at, expires_at) VALUES (?1, ?2, 'recovery', ?3, ?4, ?5, ?6)`)
      .bind(crypto.randomUUID(), await sha256Hex(token), id, c.get('user').id, now, expiresAt),
  ])
  return c.json({ url: `${new URL(c.req.url).origin}/reset/${token}`, expiresAt }, 201)
})

users.get('/users/:id/sessions', requireAdmin, async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT token_hash AS id, created_at AS createdAt, expires_at AS expiresAt, user_agent AS device
    FROM sessions WHERE user_id = ?1 AND expires_at > ?2 ORDER BY created_at DESC`).bind(c.req.param('id'), Date.now()).all<{ id: string }>()
  return c.json({ sessions: results.map((s) => ({ ...s, current: s.id === c.get('sessionHash') })) })
})

users.delete('/users/:id/sessions/:session', requireAdmin, async (c) => {
  await c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1 AND token_hash = ?2').bind(c.req.param('id'), c.req.param('session')).run()
  return c.json({ ok: true })
})

users.delete('/users/:id/sessions', requireAdmin, async (c) => {
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(c.req.param('id')),
    c.env.DB.prepare('UPDATE agent_credentials SET revoked_at = ?1 WHERE user_id = ?2').bind(Date.now(), c.req.param('id')),
    c.env.DB.prepare('UPDATE clipper_credentials SET revoked_at = ?1 WHERE user_id = ?2').bind(Date.now(), c.req.param('id')),
    c.env.DB.prepare('DELETE FROM clipper_codes WHERE user_id = ?1').bind(c.req.param('id')),
    c.env.DB.prepare('DELETE FROM extension_keys WHERE user_id = ?1').bind(c.req.param('id')),
  ])
  return c.json({ ok: true })
})
