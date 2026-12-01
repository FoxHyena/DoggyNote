import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { app } from './app.ts'
import { randomToken, sha256Hex, hashPassword } from './crypto.ts'
import type { Env } from './env.ts'

async function fixture() {
  const sql = new DatabaseSync(':memory:')
  sql.exec('PRAGMA foreign_keys=ON')
  const dir = new URL('../migrations/', import.meta.url)
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) sql.exec(readFileSync(new URL(file, dir), 'utf8'))
  for (const id of ['rex', 'fido']) {
    sql.prepare('INSERT INTO users(id,username,pw_hash,is_admin,created_at) VALUES(?,?,?,?,?)').run(id, id, 'unused', 0, 1)
    sql.prepare('INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)').run(await sha256Hex(id), id, 1, Date.now() + 3600000)
  }
  const db = {
    prepare(source: string) {
      let args: unknown[] = []
      const statement = {
        bind(...values: unknown[]) { args = values; return statement },
        query() {
          const values: unknown[] = []
          const text = source.replace(/\?(\d+)/g, (_, n: string) => { values.push(args[Number(n) - 1]); return '?' })
          return { query: sql.prepare(text), values: values as (string | number | null)[] }
        },
        async all() { const { query, values } = statement.query(); return { results: query.all(...values) } },
        async first() { const { query, values } = statement.query(); return query.get(...values) ?? null },
        async run() { const { query, values } = statement.query(); if (/^SELECT/i.test(source)) return { results: query.all(...values), meta: { changes: 0 } }; const r = query.run(...values); return { success: true, results: [], meta: { changes: Number(r.changes) } } },
      }
      return statement
    },
    async batch(statements: { run(): Promise<unknown> }[]) {
      sql.exec('BEGIN')
      try { const result = []; for (const s of statements) result.push(await s.run()); sql.exec('COMMIT'); return result } catch (e) { sql.exec('ROLLBACK'); throw e }
    },
  } as unknown as D1Database
  const env = { DB: db } as Env
  const request = (path: string, method = 'GET', body?: unknown, token: string | null = 'rex', extraHeaders: Record<string, string> = {}) => app.request(`/api${path}`, {
    method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json', 'x-doggynote-protocol': '4', ...extraHeaders },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }, env)
  const object = (id: string, value: Record<string, unknown>, owner: string | null = null) => {
    sql.prepare('INSERT INTO objects(id,kind,board_id,data,seq,updated_at,owner_id) VALUES(?,?,?,?,1,1,?)').run(id, String(value.kind), String(value.boardId ?? '') || null, JSON.stringify({ id, ...value }), owner)
  }
  return { request, sql, object }
}

it('saves, clears and isolates profile changes and returns names on cookie and bearer sessions', async () => {
  const f = await fixture()
  try {
    expect((await f.request('/me/profile', 'PATCH', { displayName: 'Oreo' }, null)).status).toBe(401)
    for (const body of [null, [], {}, { displayName: 1 }, { displayName: {} }, { displayName: 'x'.repeat(65) }, { displayName: 'two\nlines' }]) {
      expect((await f.request('/me/profile', 'PATCH', body)).status).toBe(400)
    }
    expect((await f.request('/me/profile', 'PATCH', { personColor: 'invalid' })).status).toBe(400)
    const coloured = await f.request('/me/profile', 'PATCH', { personColor: 'lilac' })
    expect((await coloured.json()).user).toMatchObject({ personColor: 'lilac', displayName: null })
    const saved = await f.request('/me/profile', 'PATCH', { displayName: '  Oreo 🐺  ', id: 'fido', username: 'changed', isAdmin: true })
    expect(saved.headers.get('cache-control')).toBe('no-store')
    expect((await saved.json()).user).toMatchObject({ id: 'rex', username: 'rex', displayName: 'Oreo 🐺', personColor: 'lilac', isAdmin: false, avatarId: null })
    expect((await (await f.request('/me')).json()).user.displayName).toBe('Oreo 🐺')
    expect((await (await f.request('/me', 'GET', undefined, 'fido')).json()).user.displayName).toBeNull()
    expect((await f.request('/me/profile', 'PATCH', { displayName: 'Oreo 🐺' }, 'fido')).status).toBe(200)
    f.sql.prepare('UPDATE users SET pw_hash=? WHERE id=?').run(await hashPassword('goodboy123'), 'rex')
    const login = await f.request('/auth/login', 'POST', { username: 'rex', password: 'goodboy123', bearer: true }, null)
    const session = await login.json()
    expect(session.user.displayName).toBe('Oreo 🐺')
    expect(session.token).toBeTypeOf('string')
    expect(login.headers.get('set-cookie')).toContain('dn_session=')
    for (const displayName of ['   ', null]) {
      expect((await (await f.request('/me/profile', 'PATCH', { displayName })).json()).user.displayName).toBeNull()
    }
  } finally { f.sql.close() }
})

it('validates signup names before consuming invitations and allows unnamed signups', async () => {
  const f = await fixture()
  try {
    for (const [index, displayName] of ['  New Pup 🐾  ', undefined].entries()) {
      const token = randomToken()
      f.sql.prepare("INSERT INTO account_links(id,kind,token_hash,created_by,created_at,expires_at) VALUES(?,'invite',?,'rex',1,?)").run(`invite-${index}`, await sha256Hex(token), Date.now() + 100000)
      const signup = { token, username: `pup${index}`, password: 'goodboy123' }
      expect((await f.request('/auth/signup', 'POST', { ...signup, displayName: 'x'.repeat(65) }, null)).status).toBe(400)
      const result = await f.request('/auth/signup', 'POST', { ...signup, displayName }, null)
      expect(result.status).toBe(200)
      expect((await result.json()).user.displayName).toBe(index === 0 ? 'New Pup 🐾' : null)
    }
  } finally { f.sql.close() }
})

it('refreshes unchanged comment identities without exposing private or deleted comment authors', async () => {
  const f = await fixture()
  try {
    for (const [id, owner] of [['shared', 'rex'], ['secret', 'fido']]) {
      f.object(id!, { kind: 'board', title: id, parentId: null })
      f.sql.prepare('INSERT INTO board_access(board_id,owner_id,legacy) VALUES(?,?,0)').run(id!, owner!)
    }
    for (const id of ['visible', 'private', 'deleted', 'purged']) f.sql.prepare("INSERT INTO users(id,username,pw_hash,created_at,display_name) VALUES(?,?,'unused',1,?)").run(id, id, `${id} name`)
    f.object('note', { kind: 'card', type: 'note', boardId: 'shared', content: { md: 'Note' } })
    f.object('old-comment', { kind: 'comment', boardId: 'shared', cardId: 'note', authorId: 'visible', author: 'Old username', text: 'Hello' })
    f.object('secret-comment', { kind: 'comment', boardId: 'secret', authorId: 'private' })
    f.object('deleted-comment', { kind: 'comment', boardId: 'shared', authorId: 'deleted', deletedAt: 1 }, 'fido')
    f.object('purged-comment', { kind: 'comment', boardId: 'shared', authorId: 'purged', purged: true }, 'rex')
    const first = await (await f.request('/sync?since=0')).json()
    expect(first.profiles).toEqual([{ id: 'visible', username: 'visible', displayName: 'visible name' }])
    f.sql.prepare('UPDATE users SET display_name=? WHERE id=?').run('Changed name 🐺', 'visible')
    const next = await (await f.request(`/sync?since=100&accessRevision=${first.accessRevision}`)).json()
    expect(next.objects).toEqual([])
    expect(next.profiles[0].displayName).toBe('Changed name 🐺')
    expect(JSON.parse(String(f.sql.prepare("SELECT data FROM objects WHERE id='old-comment'").get()!.data)).author).toBe('Old username')
    f.sql.prepare("INSERT INTO shares(token,board_id,created_by,created_at,permission) VALUES('public-link','shared','rex',1,'view')").run()
    const shared = await (await f.request('/share/public-link', 'GET', undefined, null)).json()
    expect(shared.profiles).toEqual(next.profiles)
    expect(shared.objects.some((o: { id: string }) => o.id === 'deleted-comment')).toBe(false)
    f.sql.prepare("DELETE FROM users WHERE id='visible'").run()
    expect((await (await f.request('/sync?since=100')).json()).profiles).toEqual([])
  } finally { f.sql.close() }
})

it('revalidates the signed-in roster on the final sync page, after renames, private row changes and access changes', async () => {
  const f = await fixture()
  try {
    f.object('shared', { kind: 'board', title: 'Shared', parentId: null })
    f.sql.exec("INSERT INTO board_access(board_id,owner_id,legacy) VALUES('shared','rex',0)")
    f.object('comment', { kind: 'comment', boardId: 'shared', authorId: 'fido' })
    const initial = await (await f.request('/sync?since=0&profileRevision=')).json()
    expect(initial.reset).toBe(true)
    expect(initial.profiles).toBeUndefined()
    const pull = async (cursor: number, revision = '', access = initial.accessRevision) =>
      (await f.request(`/sync?since=${cursor}&accessRevision=${access}&profileRevision=${encodeURIComponent(revision)}`)).json()
    const first = await pull(0)
    expect(first.profiles.map((p: { id: string }) => p.id)).toEqual(['fido'])
    expect((await pull(first.cursor, first.profileRevision)).profiles).toBeUndefined()
    f.sql.exec("UPDATE users SET display_name='Pup' WHERE id='fido'")
    const renamed = await pull(first.cursor, first.profileRevision)
    expect(renamed.profiles[0].displayName).toBe('Pup')
    f.sql.exec("UPDATE objects SET owner_id='fido' WHERE id='comment'")
    const hidden = await pull(first.cursor, renamed.profileRevision)
    expect(hidden.profiles).toEqual([])
    f.sql.exec("UPDATE objects SET owner_id=NULL WHERE id='comment'")
    const visible = await pull(first.cursor, hidden.profileRevision)
    expect(visible.profiles).toHaveLength(1)
    f.sql.exec("UPDATE board_access SET owner_id='fido' WHERE board_id='shared'; UPDATE counters SET value=value+1 WHERE name='access_revision'")
    const revoked = await pull(0, visible.profileRevision)
    expect(revoked.reset).toBe(true)
    expect((await pull(0, visible.profileRevision, revoked.accessRevision)).profiles).toEqual([])
    f.sql.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1000)
      INSERT INTO objects(id,kind,board_id,data,seq,updated_at)
      SELECT 'c'||i,'card','shared',json_object('id','c'||i,'kind','card','boardId','shared'),10+i,1 FROM n`)
    const page = await pull(0, '', revoked.accessRevision)
    expect(page.more).toBe(true)
    expect(page.profiles).toBeUndefined()
    const last = await pull(page.cursor, '', revoked.accessRevision)
    expect(last.more).toBe(false)
    expect(last.profiles).toEqual([])
  } finally { f.sql.close() }
})

it('keeps account-bound work and sign-out attached to the session that opened the editor', async () => {
  const f = await fixture()
  try {
    const cookie = { cookie: 'dn_session=fido' }
    expect((await f.request('/me', 'GET', undefined, null, cookie)).status).toBe(200)
    const previous = { ...cookie, 'x-doggynote-account': 'rex' }
    const edit = await f.request('/me/profile', 'PATCH', { displayName: 'New name' }, null, previous)
    expect(edit.status).toBe(401)
    expect(await edit.json()).toMatchObject({ reason: 'account_changed' })
    expect((await f.request('/inbox/capture', 'POST', { changes: [] }, null, previous)).status).toBe(401)
    expect((await f.request('/inbox/capture', 'POST', { changes: [] }, null, { ...cookie, 'x-doggynote-protocol': '3' })).status).toBe(426)
    const logout = await f.request('/auth/logout', 'POST', {}, null, previous)
    expect(logout.status).toBe(401)
    expect(logout.headers.get('set-cookie')).toBeNull()
    const current = { ...cookie, 'x-doggynote-account': 'fido' }
    expect(await (await f.request('/me', 'GET', undefined, null, current)).json()).toMatchObject({ user: { id: 'fido', displayName: null } })
    const signedOut = await f.request('/auth/logout', 'POST', {}, null, current)
    expect(signedOut.status).toBe(200)
    expect(signedOut.headers.get('set-cookie')).toBeNull()
    expect((await f.request('/me', 'GET', undefined, null, cookie)).status).toBe(401)
  } finally { f.sql.close() }
})
