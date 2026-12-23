import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { app } from './app.ts'
import { sha256Hex } from './crypto.ts'
import type { Env } from './env.ts'
import host from './extensionHost.ts'

const SITE = 'https://notepad.dog/api', HOST = 'https://extensions.test'

async function fixture(on = true) {
  const sql = new DatabaseSync(':memory:')
  sql.exec('PRAGMA foreign_keys=ON')
  const dir = new URL('../migrations/', import.meta.url)
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) sql.exec(readFileSync(new URL(file, dir), 'utf8'))
  for (const id of ['rex', 'fido', 'luna']) {
    sql.prepare('INSERT INTO users(id,username,pw_hash,is_admin,created_at) VALUES(?,?,?,?,?)').run(id, id, 'unused', id === 'rex' ? 1 : 0, 1)
    sql.prepare('INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)').run(await sha256Hex(id), id, 1, Date.now() + 3600000)
  }
  const db = {
    prepare(source: string) {
      let args: unknown[] = []
      const query = () => {
        const values: unknown[] = []
        const text = source.replace(/\?(\d+)/g, (_, n: string) => { values.push(args[Number(n) - 1]); return '?' })
        return { query: sql.prepare(text), values: values as (string | number | null)[] }
      }
      const statement = {
        bind(...values: unknown[]) { args = values; return statement },
        async all() { const q = query(); return { results: q.query.all(...q.values) } },
        async first() { const q = query(); return q.query.get(...q.values) ?? null },
        async run() { const q = query(); return { success: true, meta: { changes: Number(q.query.run(...q.values).changes) } } },
      }
      return statement
    },
    async batch(statements: { run(): Promise<unknown> }[]) { const out = []; for (const s of statements) out.push(await s.run()); return out },
  } as unknown as D1Database
  const stored = new Map<string, string>()
  const BUCKET = {
    async put(key: string, value: Uint8Array | string) { stored.set(key, typeof value === 'string' ? value : new TextDecoder().decode(value)) },
    async get(key: string) { const body = stored.get(key); return body === undefined ? null : { body } },
    async head(key: string) { return stored.has(key) ? {} : null },
    async delete(keys: string | string[]) { for (const key of [keys].flat()) stored.delete(key) },
  } as unknown as R2Bucket
  const env = { DB: db, BUCKET, ASSET_TOKEN_SECRET: 'test', ...(on && { EXTENSIONS_URL: HOST }) } as unknown as Env
  const call = (token: string, path: string, json?: object, method = json ? 'POST' : 'GET') => app.request(`${SITE}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-doggynote-protocol': '4' }, ...(json && { body: JSON.stringify(json) }) }, env)
  const key = async (who: string) => ((await (await call(who, '/extension-key', {})).json()) as { token: string }).token
  type Listed = { id: string; url: string | null; state?: string; version?: number; versions?: { version: number }[] }
  const list = async (who: string) => ((await (await call(who, '/extensions')).json()) as { extensions: Listed[] }).extensions
  const open = (url: string) => host.fetch(new Request(url), { BUCKET })
  return { call, key, list, open, stored, sql }
}
const code = (n: number | string) => ({ name: 'Timer', height: 200, code: `/* ${n} */` })

it('runs nothing until an admin approves it once, then puts each new version live', async () => {
  const f = await fixture(), key = await f.key('fido')
  expect(await (await f.call(key, '/extensions/timer/versions', code(1))).json()).toEqual({ id: 'timer', version: 1, state: 'waiting' })
  const page = `${HOST}/x/timer/${await sha256Hex('/* 1 */')}`
  expect((await f.open(page)).status).toBe(404)
  // Only its owner and admins know about it yet.
  expect(await f.list('luna')).toEqual([])
  expect(await f.list('fido')).toMatchObject([{ id: 'timer', url: null, state: 'waiting' }])
  for (const who of ['fido', 'luna']) expect((await f.call(who, '/extensions/timer/on', {})).status).toBe(403)
  expect((await f.call('rex', '/extensions/timer/on', {})).status).toBe(200)
  expect(await f.list('luna')).toEqual([{ id: 'timer', name: 'Timer', height: 200, url: page }])

  const served = await f.open(page)
  expect(served.status).toBe(200)
  const csp = served.headers.get('content-security-policy')!
  expect(csp).toMatch(/^sandbox allow-scripts; default-src 'none'/)
  expect(csp).toContain(`${page}.js`)
  expect(csp).toContain("require-trusted-types-for 'script'; trusted-types default")
  expect(await (await f.open(`${page}.js`)).text()).toBe('/* 1 */')

  expect(await (await f.call(key, '/extensions/timer/versions', code(2))).json()).toEqual({ id: 'timer', version: 2, state: 'on' })
  expect((await f.list('luna'))[0]!.url).toBe(`${HOST}/x/timer/${await sha256Hex('/* 2 */')}`)
  // The same code again isn't a new version.
  expect(await (await f.call(key, '/extensions/timer/versions', code(2))).json()).toMatchObject({ version: 2 })
})

it('goes back a version, and turning it off stops the page and later versions', async () => {
  const f = await fixture(), key = await f.key('fido')
  for (const n of [1, 2]) await f.call(key, '/extensions/timer/versions', code(n))
  await f.call('rex', '/extensions/timer/on', {})
  expect((await f.call('luna', '/extensions/timer/live', { version: 1 })).status).toBe(404)
  expect((await f.call('fido', '/extensions/timer/live', { version: 9 })).status).toBe(404)
  expect((await f.call('fido', '/extensions/timer/live', { version: 1 })).status).toBe(200)
  const url = (await f.list('luna'))[0]!.url!
  expect(url).toContain(await sha256Hex('/* 1 */'))

  expect((await f.call('fido', '/extensions/timer/off', {})).status).toBe(403)
  expect((await f.call('rex', '/extensions/timer/off', {})).status).toBe(200)
  expect((await f.open(url)).status).toBe(404)
  expect(await f.list('luna')).toEqual([])
  expect(await (await f.call(key, '/extensions/timer/versions', code(3))).json()).toMatchObject({ version: 3, state: 'off' })
  expect((await f.open(`${HOST}/x/timer/${await sha256Hex('/* 3 */')}`)).status).toBe(404)
  await f.call('rex', '/extensions/timer/on', {})
  expect((await f.list('luna'))[0]!.url).toContain(await sha256Hex('/* 3 */'))
})

it('a publish key only publishes its owner’s extensions', async () => {
  const f = await fixture(), fido = await f.key('fido'), luna = await f.key('luna')
  await f.call(fido, '/extensions/timer/versions', code(1))
  await f.call('rex', '/extensions/timer/on', {})
  expect((await f.call(luna, '/extensions/timer/versions', code('hers'))).status).toBe(403)
  expect(await f.list('fido')).toMatchObject([{ version: 1 }])
  // Not a way into anything else, and a session isn't a publish key.
  for (const path of ['/me', '/extensions', '/sync?since=0']) expect((await f.call(fido, path)).status).toBe(401)
  expect((await f.call('fido', '/extensions/timer/versions', code(2))).status).toBe(401)
  // Replaced, removed and expired keys stop working.
  const next = await f.key('fido')
  expect((await f.call(fido, '/extensions/timer/versions', code(2))).status).toBe(401)
  f.sql.prepare('UPDATE extension_keys SET expires_at=1 WHERE user_id=?').run('fido')
  expect((await f.call(next, '/extensions/timer/versions', code(2))).status).toBe(401)
  await f.call('luna', '/extension-key', undefined, 'DELETE')
  expect((await f.call(luna, '/extensions/hers/versions', code(1))).status).toBe(401)
})

it('refuses bad packages, and keeps the last 20 versions and the live one', async () => {
  const f = await fixture(), key = await f.key('fido')
  for (const [id, body, status] of [
    ['Timer', code(1), 400], ['..%2Fx', code(1), 400], ['timer', { ...code(1), name: ' ' }, 400], ['timer', { ...code(1), height: 5000 }, 400],
    ['timer', { ...code(1), code: '' }, 400], ['timer', { ...code(1), code: 'x'.repeat(1024 * 1024 + 1) }, 413],
  ] as const) expect((await f.call(key, `/extensions/${id}/versions`, body)).status, id).toBe(status)
  expect(f.stored.size).toBe(0)

  for (let n = 1; n <= 24; n++) await f.call(key, '/extensions/timer/versions', code(n))
  const [timer] = await f.list('fido')
  expect(timer!.versions!.map((v) => v.version)).toEqual(Array.from({ length: 20 }, (_, i) => 24 - i))
  expect(f.stored.size).toBe(20)
  // Code published before, then replaced, is a version of its own again.
  expect(await (await f.call(key, '/extensions/timer/versions', code(23))).json()).toMatchObject({ version: 25 })
  expect(f.stored.has(`extensions/timer/${await sha256Hex('/* 23 */')}.js`)).toBe(true)
})

it('is off without an address of its own, and that address serves nothing else', async () => {
  const off = await fixture(false)
  expect(await (await off.call('fido', '/extensions')).json()).toEqual({ enabled: false, extensions: [], key: null })
  expect((await off.call('fido', '/extension-key', {})).status).toBe(404)
  const f = await fixture(), key = await f.key('fido')
  await f.call(key, '/extensions/timer/versions', code(1)); await f.call('rex', '/extensions/timer/on', {})
  f.stored.set('avatars/secret.png', 'private')
  for (const path of ['/', '/avatars/secret.png', '/x/timer/on', '/x/../avatars/secret.png', '/x/timer/abc', '/api/me']) expect((await f.open(`${HOST}${path}`)).status, path).toBe(404)
  expect((await host.fetch(new Request(`${HOST}/x/timer/1`, { method: 'POST' }), {} as never)).status).toBe(405)
  // The app's own address never serves a published page.
  expect((await f.call('rex', `/x/timer/${await sha256Hex('/* 1 */')}`)).status).toBe(404)
})

it('a page can’t be asked for with an address that changes its rules', async () => {
  const f = await fixture(), key = await f.key('fido')
  await f.call(key, '/extensions/timer/versions', code(1)); await f.call('rex', '/extensions/timer/on', {})
  const page = `/x/timer/${await sha256Hex('/* 1 */')}`
  expect((await f.open(`${HOST}${page}`)).status).toBe(200)
  // The address is part of the page's rules, where ; ends one and starts the next.
  for (const before of ['/x/;require-trusted-types-for;', '/x/,', '/other', '/x/a']) expect((await f.open(`${HOST}${before}${page}`)).status, before).toBe(404)
})

it('signing someone out everywhere, or recovering their account, stops their publish key', async () => {
  const f = await fixture()
  const publish = (key: string) => f.call(key, '/extensions/timer/versions', code(1))
  const first = await f.key('fido')
  expect((await publish(first)).status).toBe(201)
  expect((await f.call('rex', '/users/fido/sessions', undefined, 'DELETE')).status).toBe(200)
  expect((await publish(first)).status).toBe(401)

  const second = await f.key('luna'), token = 'r'.repeat(43)
  f.sql.prepare("INSERT INTO account_links(id,kind,token_hash,user_id,created_by,created_at,expires_at) VALUES('l','recovery',?,'luna','rex',1,?)").run(await sha256Hex(token), Date.now() + 60_000)
  expect((await f.call('nobody', '/auth/reset', { token, password: 'new-password' })).status).toBe(200)
  expect((await f.call(second, '/extensions/hers/versions', code(1))).status).toBe(401)
})

it('is turned on at an address of its own, which the site and the Mac app both allow', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
  const at = /^EXTENSIONS_URL = "(.+)"$/m.exec(read('../wrangler.toml'))?.[1]
  expect(at).toMatch(/^https:\/\/doggynote-extensions\.[a-z0-9-]+\.workers\.dev$/)
  // Anywhere this is missing, every extension is a blank card.
  for (const file of ['../../web/public/_headers', '../../desktop/src-tauri/tauri.conf.json']) expect(read(file), file).toMatch(new RegExp(`frame-src[^;\\n]* ?${at}/x/`))
})
