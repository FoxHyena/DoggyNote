import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { app } from './app.ts'
import { b64url, sha256Hex } from './crypto.ts'
import type { Env } from './env.ts'
import { Notifier, allowedEndpoint, scheduleNotification, sendNextDue } from './push.ts'
import { encryptPush, vapidPublicKey } from './webPush.ts'

afterEach(() => vi.unstubAllGlobals())

async function fixture() {
  const sql = new DatabaseSync(':memory:')
  sql.exec('PRAGMA foreign_keys=ON')
  const dir = new URL('../migrations/', import.meta.url)
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) sql.exec(readFileSync(new URL(file, dir), 'utf8'))
  const now = Date.now()
  for (const id of ['rex', 'fido']) {
    sql.prepare('INSERT INTO users(id,username,pw_hash,is_admin,created_at) VALUES(?,?,?,?,?)').run(id, id, 'unused', 0, now)
    sql.prepare('INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)').run(await sha256Hex(`session-${id}`), id, now, now + 86400000)
  }
  sql.prepare("INSERT INTO objects(id,kind,data,seq,updated_at) VALUES('den','board',?,1,?)").run(JSON.stringify({ id: 'den', kind: 'board', title: 'Den', parentId: null }), now)
  sql.prepare("INSERT INTO board_access(board_id,owner_id,legacy) VALUES('den','rex',0)").run()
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
    async batch(statements: { run(): Promise<unknown> }[]) { const results = []; for (const s of statements) results.push(await s.run()); return results },
  } as unknown as D1Database
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair
  const alarms: number[] = []
  const env = { DB: db, VAPID_KEY: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)) } as Env
  let alarm: number | null = null
  const notifier = new Notifier({ storage: { async getAlarm() { return alarm }, async setAlarm(at: number) { alarm = at; alarms.push(at) } } } as unknown as DurableObjectState, env)
  env.NOTIFIER = { idFromName: () => 'clock', get: () => ({ fetch: (url: string, init: RequestInit) => notifier.fetch(new Request(url, init)) }) } as unknown as DurableObjectNamespace
  /** As the runtime does: the alarm is cleared before its handler runs. */
  const ring = async () => { alarm = null; await notifier.alarm() }
  const request = (path: string, body?: unknown, who = 'rex', method = body === undefined ? 'GET' : 'POST') => app.request(`/api${path}`, { method, headers: { authorization: `Bearer session-${who}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env)
  const device = async (name: string) => {
    const keys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair
    return { endpoint: `https://web.push.apple.com/${name}`, keys: { p256dh: b64url(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))), auth: b64url(crypto.getRandomValues(new Uint8Array(16))) } }
  }
  /** Stand in for the push services. Returns the addresses that were sent to. */
  const service = (status: (url: string) => number) => {
    const sent: string[] = []
    vi.stubGlobal('fetch', async (url: string) => { sent.push(url.split('/').pop()!); return new Response(null, { status: status(url) }) })
    return sent
  }
  const count = (table: string) => Number(sql.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n)
  return { sql, env, request, device, service, count, alarms, ring }
}

it('encrypts exactly as the example in RFC 8291', async () => {
  const x = 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN'
  const jwk = { kty: 'EC', crv: 'P-256', x: '_jP0qw3qcZFNtVgj9ztUlI9BMG2SBzLbuaWaUyhkgiA', y: 'Dll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8', d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' }
  const { d: _, ...open } = jwk
  const curve = { name: 'ECDH', namedCurve: 'P-256' }
  const sender = { privateKey: await crypto.subtle.importKey('jwk', jwk, curve, true, ['deriveBits']), publicKey: await crypto.subtle.importKey('jwk', open, curve, true, []) }
  const salt = new Uint8Array(Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'))
  const body = await encryptPush('When I grow up, I want to be a watermelon', { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' }, sender, salt)
  expect(b64url(body)).toBe(x)
})

it('only posts to real push services', async () => {
  const env = {} as Env
  for (const url of ['https://fcm.googleapis.com/fcm/send/abc', 'https://web.push.apple.com/abc', 'https://updates.push.services.mozilla.com/wpush/v2/abc', 'https://wns2-by3p.notify.windows.com/w/?token=abc']) expect(allowedEndpoint(url, env), url).toBe(true)
  for (const url of ['http://fcm.googleapis.com/x', 'https://example.org/x', 'https://push.apple.com.example.org/x', 'https://fcm.googleapis.com:8443/x', 'https://a@web.push.apple.com/x', 'http://localhost:9/x', 'https://169.254.169.254/x', '', null]) expect(allowedEndpoint(url, env), String(url)).toBe(false)
  expect(allowedEndpoint('http://localhost:9/x', { DEV_DIAG: '1' } as Env)).toBe(true)
  const f = await fixture()
  expect((await f.request('/push/device', { ...await f.device('a'), endpoint: 'https://example.org/x' })).status).toBe(400)
  expect((await f.request('/push/device', { ...await f.device('a'), keys: { p256dh: 'short', auth: 'short' } })).status).toBe(400)
  expect(f.count('push_devices')).toBe(0)
})

it('offers nothing until the server has a key', async () => {
  const f = await fixture()
  expect((await (await f.request('/push/key')).json() as { key: string }).key).toBe(vapidPublicKey(f.env.VAPID_KEY))
  delete f.env.VAPID_KEY
  expect(await (await f.request('/push/key')).json()).toEqual({ key: null })
  expect((await f.request('/push/device', await f.device('a'))).status).toBe(503)
  expect((await app.request('/api/push/key', {}, f.env)).status).toBe(401)
})

it('wakes at the saved time and tells each of that person’s devices once', async () => {
  const f = await fixture(), sent = f.service(() => 201)
  for (const name of ['phone', 'laptop']) expect((await f.request('/push/device', await f.device(name))).status).toBe(200)
  await f.request('/push/device', await f.device('fidos'), 'fido')
  const fireAt = Date.now() + 60_000
  await scheduleNotification(f.env, { id: 'walk', userId: 'rex', boardId: 'den', title: 'Walk', body: 'Time to go', fireAt })
  expect(f.alarms.at(-1)).toBe(fireAt)
  await sendNextDue(f.env, fireAt - 1)
  expect(sent).toEqual([])
  await sendNextDue(f.env, fireAt)
  expect(sent.sort()).toEqual(['laptop', 'phone'])
  await sendNextDue(f.env, fireAt)
  expect(sent).toHaveLength(2)
  // The same id again moves the time instead of adding a second one.
  await scheduleNotification(f.env, { id: 'walk', userId: 'rex', title: 'Walk', body: 'x', fireAt })
  await scheduleNotification(f.env, { id: 'walk', userId: 'rex', title: 'Walk', body: 'x', fireAt: fireAt + 5 })
  expect(f.count('notifications')).toBe(1)
})

it('stays quiet about a board the person can no longer open', async () => {
  const f = await fixture(), sent = f.service(() => 201)
  await f.request('/push/device', await f.device('fidos'), 'fido')
  await scheduleNotification(f.env, { id: 'secret', userId: 'fido', boardId: 'den', title: 'Den', body: 'x', fireAt: 1 })
  await sendNextDue(f.env)
  expect(sent).toEqual([])
  expect(f.count('notifications')).toBe(0)
})

it('signing out, or removing the account, stops a device', async () => {
  const f = await fixture(), sent = f.service(() => 201)
  await f.request('/push/device', await f.device('phone'))
  await f.request('/push/device', await f.device('phone'), 'fido') // Fido signed in on the same browser.
  expect(f.count('push_devices')).toBe(1)
  await scheduleNotification(f.env, { id: 'a', userId: 'rex', title: 'a', body: 'a', fireAt: 1 })
  await sendNextDue(f.env)
  expect(sent).toEqual([])
  // Someone else can't turn it off.
  await f.request('/push/device', { endpoint: 'https://web.push.apple.com/phone' }, 'rex', 'DELETE')
  expect(f.count('push_devices')).toBe(1)
  await f.request('/auth/logout', {}, 'fido')
  expect(f.count('push_devices')).toBe(0)
  await scheduleNotification(f.env, { id: 'b', userId: 'fido', title: 'b', body: 'b', fireAt: Date.now() + 1000 })
  f.sql.exec("DELETE FROM users WHERE id='fido'")
  expect(f.count('notifications')).toBe(0)
})

it('forgets dead devices, retries an outage, and never tells a device twice', async () => {
  const f = await fixture()
  await f.request('/push/device', await f.device('gone')); await f.request('/push/device', await f.device('phone'))
  let sent = f.service((url) => url.endsWith('gone') ? 410 : 503)
  await scheduleNotification(f.env, { id: 'a', userId: 'rex', title: 'a', body: 'a', fireAt: 1 })
  await sendNextDue(f.env)
  expect(sent.sort()).toEqual(['gone', 'phone'])
  expect(f.count('push_devices')).toBe(1)
  expect(f.count('notifications')).toBe(1)
  for (let i = 0; i < 10; i++) await sendNextDue(f.env, Date.now() + 86_400_000 * (i + 1) / 20)
  expect(sent.filter((name) => name === 'phone')).toHaveLength(5) // Then it gives up.
  expect(f.count('notifications')).toBe(0)
  await f.request('/push/device', await f.device('laptop'))
  sent = f.service((url) => url.endsWith('laptop') ? 201 : 503)
  await scheduleNotification(f.env, { id: 'b', userId: 'rex', title: 'b', body: 'b', fireAt: 1 })
  await sendNextDue(f.env)
  expect(f.count('notifications')).toBe(0)
})

it('keeps at most ten devices each, newest first', async () => {
  const f = await fixture()
  for (let i = 0; i < 12; i++) { await f.request('/push/device', await f.device(`d${i}`)); f.sql.exec(`UPDATE push_devices SET created_at=${i} WHERE endpoint LIKE '%/d${i}'`) }
  expect(f.count('push_devices')).toBe(10)
  expect(f.sql.prepare("SELECT 1 FROM push_devices WHERE endpoint LIKE '%/d11'").get()).toBeTruthy()
})

it('an alarm that fails tries again in a minute', async () => {
  const f = await fixture()
  f.env.DB = { prepare() { throw new Error('D1 is down') } } as unknown as D1Database
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await f.ring()
  expect(f.alarms.at(-1)).toBeGreaterThan(Date.now() + 50_000)
  warn.mockRestore()
})

it('a saved time gets its alarm even if the database fails right after', async () => {
  const f = await fixture(), db = f.env.DB, fireAt = Date.now() + 60_000
  f.env.DB = { ...db, prepare(sql: string) { if (sql.includes('MIN(fire_at)')) throw new Error('D1 is down'); return db.prepare(sql) } } as unknown as D1Database
  await scheduleNotification(f.env, { id: 'walk', userId: 'rex', title: 'Walk', body: 'x', fireAt })
  expect(f.alarms).toEqual([fireAt])
})

it('a time saved while another notification is being sent keeps its alarm', async () => {
  const f = await fixture(), db = f.env.DB, soon = Date.now() + 60_000
  f.service(() => 201)
  await scheduleNotification(f.env, { id: 'later', userId: 'rex', title: 'Later', body: 'x', fireAt: soon + 3_600_000 })
  // The clock reads the next time, then this one is saved before it sets its alarm.
  let saved = false
  f.env.DB = { ...db, prepare(sql: string) {
    if (!sql.includes('MIN(fire_at)') || saved) return db.prepare(sql)
    saved = true
    return { async first() {
      const next = await db.prepare(sql).first()
      await scheduleNotification(f.env, { id: 'soon', userId: 'rex', title: 'Soon', body: 'x', fireAt: soon })
      return next
    } }
  } } as unknown as D1Database
  await f.ring()
  expect(f.alarms.at(-1)).toBe(soon)
})
