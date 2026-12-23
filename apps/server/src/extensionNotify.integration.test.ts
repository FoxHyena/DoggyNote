import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { app } from './app.ts'
import { b64url, sha256Hex } from './crypto.ts'
import type { Env } from './env.ts'
import { sendNextDue } from './push.ts'

// What an extension may do once an admin allows it, and who its notifications reach.
// Rex is an admin and owns the board. Fido publishes the extension and can edit; Luna can only look; Bella isn't on it.

afterEach(() => vi.unstubAllGlobals())
const MINUTE = 60_000

async function fixture() {
  const sql = new DatabaseSync(':memory:')
  sql.exec('PRAGMA foreign_keys=ON')
  const dir = new URL('../migrations/', import.meta.url)
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) sql.exec(readFileSync(new URL(file, dir), 'utf8'))
  for (const id of ['rex', 'fido', 'luna', 'bella']) {
    sql.prepare('INSERT INTO users(id,username,pw_hash,is_admin,created_at) VALUES(?,?,?,?,?)').run(id, id, 'unused', id === 'rex' ? 1 : 0, 1)
    sql.prepare('INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)').run(await sha256Hex(id), id, 1, Date.now() + 86_400_000)
  }
  const object = (data: { id: string; kind: string; boardId?: string }) => sql.prepare('INSERT INTO objects(id,kind,board_id,data,seq,updated_at) VALUES(?,?,?,?,1,1)').run(data.id, data.kind, data.boardId ?? null, JSON.stringify(data))
  for (const id of ['den', 'yard']) {
    object({ id, kind: 'board', title: id, parentId: null } as never)
    sql.prepare("INSERT INTO board_access(board_id,owner_id,legacy) VALUES(?,'rex',0)").run(id)
  }
  for (const [who, permission] of [['fido', 'edit'], ['luna', 'view']]) sql.prepare('INSERT INTO board_grants(id,board_id,user_id,permission,include_children,created_by,created_at) VALUES(?,?,?,?,1,?,1)').run(`g-${who}`, 'den', who!, permission!, 'rex')
  object({ id: 'card', kind: 'card', type: 'extension', boardId: 'den', content: { extension: 'timer' } } as never)
  object({ id: 'note', kind: 'card', type: 'note', boardId: 'den', content: { md: '' } } as never)
  const db = {
    prepare(source: string) {
      let args: unknown[] = []
      const query = () => { const values: unknown[] = []; const text = source.replace(/\?(\d+)/g, (_, n: string) => { values.push(args[Number(n) - 1]); return '?' }); return { query: sql.prepare(text), values: values as (string | number | null)[] } }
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
  const BUCKET = { put: async () => {}, delete: async () => {}, get: async () => null, head: async () => null } as unknown as R2Bucket
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair
  const alarms: number[] = []
  const env = {
    DB: db, BUCKET, EXTENSIONS_URL: 'https://extensions.test', VAPID_KEY: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)),
    NOTIFIER: { idFromName: () => 'clock', get: () => ({ fetch: async (_: string, init: RequestInit) => { alarms.push(Number(init.body)); return new Response('ok') } }) },
  } as unknown as Env
  const call = async (who: string, path: string, json?: object) => app.request(`https://notepad.dog/api${path}`, { method: json ? 'POST' : 'GET', headers: { authorization: `Bearer ${who}`, 'content-type': 'application/json' }, ...(json && { body: JSON.stringify(json) }) }, env)
  const { token } = await (await call('fido', '/extension-key', {})).json() as { token: string }
  const publish = async (permissions?: unknown, code = '/* 1 */') => (await call(token, '/extensions/timer/versions', { name: 'Timer', code, permissions }))
  const allow = (list?: string[]) => call('rex', '/extensions/timer/on', list ? { allow: list } : {})
  type Listed = { can?: string[]; asks?: string[]; allowed?: string[]; version?: number }
  const list = async (who: string) => await (await call(who, '/extensions')).json() as { extensions: Listed[]; following: string[] }
  const notify = (who: string, json: object, card = 'card') => call(who, `/extension-cards/${card}/notify`, json)
  const follow = (who: string, on = true, card = 'card') => call(who, `/extension-cards/${card}/follow`, { on })
  /** Who has a notification waiting, and what it says. */
  const waiting = () => (sql.prepare('SELECT user_id,body,fire_at FROM notifications ORDER BY user_id,fire_at').all() as { user_id: string; body: string; fire_at: number }[]).map((n) => `${n.user_id}: ${n.body}`)
  /** Give each person one device, and stand in for the push service. Returns who was told. */
  const devices = async () => {
    const told: string[] = []
    for (const id of ['rex', 'fido', 'luna', 'bella']) {
      const keys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair
      sql.prepare('INSERT INTO push_devices(endpoint,session_hash,p256dh,auth,created_at) VALUES(?,?,?,?,1)').run(`https://web.push.apple.com/${id}`, await sha256Hex(id), b64url(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))), b64url(crypto.getRandomValues(new Uint8Array(16))))
    }
    vi.stubGlobal('fetch', async (url: string) => { told.push(url.split('/').pop()!); return new Response(null, { status: 201 }) })
    return told
  }
  const sendAll = async (at: number) => { while (sql.prepare('SELECT 1 FROM notifications WHERE fire_at<=?').get(at)) await sendNextDue(env, at) }
  return { sql, env, call, publish, allow, list, notify, follow, waiting, devices, sendAll, alarms }
}
/** Published, allowed, on the board. */
async function ready() {
  const f = await fixture()
  await f.publish(['notify'])
  await f.allow(['notify'])
  return f
}
const soon = () => Date.now() + 10 * MINUTE

it('can do only what its version asks for and an admin has allowed', async () => {
  const f = await fixture()
  for (const wrong of ['notify', ['email'], [1], { 0: 'name' }]) expect((await f.publish(wrong)).status, JSON.stringify(wrong)).toBe(400)
  await f.publish(['notify', 'name'])
  expect((await f.list('rex')).extensions).toMatchObject([{ asks: ['name', 'notify'], allowed: [] }])
  // What the admin saw, not everything it asks for by now.
  await f.allow(['name'])
  expect((await f.list('luna')).extensions[0]).toMatchObject({ can: ['name'] })
  expect((await f.list('luna')).extensions[0]).not.toHaveProperty('asks')
  expect((await f.allow(['email'])).status).toBe(400)
  expect((await f.call('fido', '/extensions/timer/on', { allow: ['notify'] })).status).toBe(403)
  // Off and on again changes nothing.
  await f.call('rex', '/extensions/timer/off', {})
  expect((await f.list('rex')).extensions[0]).not.toHaveProperty('can')
  await f.allow()
  expect((await f.list('luna')).extensions[0]!.can).toEqual(['name'])
  // A version that no longer asks loses it.
  await f.publish([], '/* 2 */')
  expect((await f.list('luna')).extensions[0]).not.toHaveProperty('can')
})

it('puts a version that asks for something new live without it, until an admin allows it', async () => {
  const f = await fixture()
  await f.publish()
  await f.allow([])
  // The same code: only what it asks for changed, and that's still a new version.
  expect(await (await f.publish(['notify'])).json()).toEqual({ id: 'timer', version: 2, state: 'on', waiting: ['notify'] })
  expect((await f.list('luna')).extensions[0]).not.toHaveProperty('can')
  expect((await f.follow('rex')).status).toBe(403)
  await f.allow(['notify'])
  expect((await f.list('luna')).extensions[0]!.can).toEqual(['notify'])
  expect(await (await f.publish(['notify'])).json()).toEqual({ id: 'timer', version: 2, state: 'on' })
  // Without a key for notifications, nothing is offered.
  delete f.env.VAPID_KEY
  expect((await f.list('luna')).extensions[0]).not.toHaveProperty('can')
})

it('tells only the people who asked, at the saved time', async () => {
  const f = await ready(), told = await f.devices(), at = soon()
  expect((await f.follow('luna')).status).toBe(200) // Looking is enough to be told.
  expect((await f.notify('fido', { key: 'end', at, text: 'Time’s\nup' })).status).toBe(200)
  expect(f.waiting()).toEqual(['luna: Time’s up'])
  expect(f.alarms).toEqual([at])
  // Rex asks after it was set, and still gets it.
  await f.follow('rex')
  expect(f.waiting()).toEqual(['luna: Time’s up', 'rex: Time’s up'])
  expect((await f.list('rex')).following).toEqual(['card'])
  expect((await f.list('fido')).following).toEqual([])
  await f.sendAll(at - 1)
  expect(told).toEqual([])
  await f.sendAll(at)
  expect(told.sort()).toEqual(['luna', 'rex'])
})

it('replaces, cancels, and stops for someone who changes their mind', async () => {
  const f = await ready(), at = soon()
  for (const who of ['rex', 'luna']) await f.follow(who)
  await f.notify('fido', { key: 'end', at, text: 'First' })
  await f.notify('rex', { key: 'end', at: at + MINUTE, text: 'Later' })
  await f.notify('fido', { key: 'end_2', at, text: 'Another' })
  expect(f.waiting()).toEqual(['luna: Another', 'luna: Later', 'rex: Another', 'rex: Later'])
  // "end" must not take "end_2" with it.
  await f.notify('fido', { key: 'end', at: null })
  expect(f.waiting()).toEqual(['luna: Another', 'rex: Another'])
  await f.follow('luna', false)
  expect(f.waiting()).toEqual(['rex: Another'])
  await f.notify('fido', { key: 'end_2', at, text: 'Again' })
  expect(f.waiting()).toEqual(['rex: Again'])
})

it('refuses people who can’t edit, other cards, and times or texts that make no sense', async () => {
  const f = await ready(), at = soon(), good = { key: 'a', at, text: 'x' }
  for (const who of ['luna', 'bella']) expect((await f.notify(who, good)).status, who).toBe(403)
  expect((await f.follow('bella')).status).toBe(403)
  for (const card of ['note', 'den', 'missing']) { expect((await f.notify('rex', good, card)).status, card).toBe(403); expect((await f.follow('rex', true, card)).status, card).toBe(403) }
  for (const wrong of [{ key: '' }, { key: 'a b' }, { key: 'x'.repeat(41) }, { at: 1 }, { at: Date.now() + 31 * 86_400_000 }, { at: 'soon' }, { at: at + 0.5 }, { text: '' }, { text: ' \n' }, { text: 'x'.repeat(201) }, { text: 5 }]) expect((await f.notify('fido', { ...good, ...wrong })).status, JSON.stringify(wrong)).toBe(400)
  for (let i = 0; i < 20; i++) expect((await f.notify('fido', { ...good, key: `k${i}` })).status).toBe(200)
  expect((await f.notify('fido', { ...good, key: 'one_more' })).status).toBe(400)
  expect((await f.notify('fido', { ...good, key: 'k3', text: 'changed' })).status).toBe(200)
  expect((await app.request('https://notepad.dog/api/extension-cards/card/follow', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"on":true}' }, f.env)).status).toBe(401)
})

it.each([
  ['the card is buried', "UPDATE objects SET data=json_set(data,'$.deletedAt',1) WHERE id='card'"],
  ['its board is buried', "UPDATE objects SET data=json_set(data,'$.deletedAt',1) WHERE id='den'"],
  ['the card moved to a board they can’t open', "UPDATE objects SET data=json_set(data,'$.boardId','yard') WHERE id='card'"],
  ['they lost access', "UPDATE board_grants SET revoked_at=1 WHERE user_id='luna'"],
  ['the extension was turned off', "UPDATE extensions SET off_at=1"],
  ['an admin took the permission back', "UPDATE extensions SET allowed='[]'"],
  ['they stopped following', "DELETE FROM extension_followers"],
])('sends nothing when %s by then', async (_, change) => {
  const f = await ready(), told = await f.devices(), at = soon()
  await f.follow('luna')
  await f.notify('fido', { key: 'end', at, text: 'Time’s up' })
  f.sql.exec(change)
  await f.sendAll(at)
  expect(told).toEqual([])
  expect(f.waiting()).toEqual([])
})
