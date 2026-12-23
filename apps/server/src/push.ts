import { Hono } from 'hono'
import { COPY } from '@doggynote/theme'
import type { AppEnv, Env } from './env.ts'
import { loadAccess } from './access.ts'
import { followedCard } from './extensionCards.ts'
import { fromB64url } from './crypto.ts'
import { sendPush, vapidPublicKey, type PushDevice } from './webPush.ts'

const MAX_DEVICES = 10
const MAX_ATTEMPTS = 5
const SITE = 'https://notepad.dog'

/** The server posts to this address, so only real push services are accepted. */
export function allowedEndpoint(value: unknown, env: Env): value is string {
  if (typeof value !== 'string' || value.length > 1000) return false
  let url: URL
  try { url = new URL(value) } catch { return false }
  if (env.DEV_DIAG === '1' && url.protocol === 'http:' && url.hostname === 'localhost') return true
  return url.protocol === 'https:' && !url.port && !url.username && !url.password
    && /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)+push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)$/.test(url.hostname)
}
const validKey = (value: unknown, bytes: number): value is string => {
  try { return typeof value === 'string' && value.length < 200 && fromB64url(value).length === bytes } catch { return false }
}

export type Scheduled = { id: string; userId: string; title: string; body: string; fireAt: number; /** Opened on click. Not sent if the person can no longer open it. */ boardId?: string; /** From an extension card. Sent only if that person still follows it. */ cardId?: string }

/** Save a notification for its time. The same id again replaces the earlier one. */
export const scheduleNotification = (env: Env, n: Scheduled) => scheduleNotifications(env, [n])
export async function scheduleNotifications(env: Env, list: Scheduled[]) {
  if (!list.length) return
  await env.DB.batch(list.map((n) => env.DB.prepare(`INSERT INTO notifications (id,user_id,board_id,title,body,fire_at,card_id) VALUES (?1,?2,?3,?4,?5,?6,?7)
    ON CONFLICT(id) DO UPDATE SET user_id=excluded.user_id, board_id=excluded.board_id, card_id=excluded.card_id, title=excluded.title, body=excluded.body, fire_at=excluded.fire_at, attempts=0`)
    .bind(n.id, n.userId, n.boardId ?? null, n.title.slice(0, 100), n.body.slice(0, 300), n.fireAt, n.cardId ?? null)))
  await env.NOTIFIER.get(env.NOTIFIER.idFromName('clock')).fetch('https://notifier/arm', { method: 'POST', body: String(Math.min(...list.map((n) => n.fireAt))) })
}

/** Send the one notification that has waited longest, if its time has come. One at a time stays well inside the free plan's limits per run. */
export async function sendNextDue(env: Env, now = Date.now()) {
  const due = await env.DB.prepare('SELECT n.id,n.user_id,n.board_id,n.title,n.body,n.fire_at,n.attempts,n.card_id,u.is_admin FROM notifications n JOIN users u ON u.id=n.user_id WHERE n.fire_at<=?1 ORDER BY n.fire_at LIMIT 1').bind(now)
    .first<{ id: string; user_id: string; board_id: string | null; title: string; body: string; fire_at: number; attempts: number; card_id: string | null; is_admin: number }>()
  if (!due) return
  // Only this version: it may have been replaced with a later time while it was being sent.
  const done = () => env.DB.prepare('DELETE FROM notifications WHERE id=?1 AND fire_at=?2').bind(due.id, due.fire_at).run()
  // A card can have been moved, buried or turned off since, so it says which board it's on now.
  const card = due.card_id ? await followedCard(env, due.card_id, due.user_id) : null
  const board = due.card_id ? card?.boardId : due.board_id
  const allowed = due.card_id && !card ? false : !board || (await loadAccess(env.DB, { id: due.user_id, isAdmin: !!due.is_admin })).canRead(board)
  if (!env.VAPID_KEY || !allowed) return void await done()
  const { results: devices } = await env.DB.prepare('SELECT d.endpoint,d.p256dh,d.auth FROM push_devices d JOIN sessions s ON s.token_hash=d.session_hash WHERE s.user_id=?1 AND s.expires_at>?2 ORDER BY d.created_at DESC LIMIT ?3')
    .bind(due.user_id, now, MAX_DEVICES).all<PushDevice>()
  const message = { tag: due.id, title: due.title, body: due.body, board: board ?? null }
  const statuses = await Promise.all(devices.map((device) => sendPush(device, message, env.VAPID_KEY!, SITE)))
  for (const [i, status] of statuses.entries()) if (status === 404 || status === 410) await env.DB.prepare('DELETE FROM push_devices WHERE endpoint=?1').bind(devices[i].endpoint).run()
  // Try again only if it reached nobody, so no device is told twice.
  const retry = !statuses.some((s) => s >= 200 && s < 300) && statuses.some((s) => s === 0 || s === 429 || s >= 500)
  if (!retry || due.attempts + 1 >= MAX_ATTEMPTS) return void await done()
  await env.DB.prepare('UPDATE notifications SET attempts=attempts+1, fire_at=?3 WHERE id=?1 AND fire_at=?2').bind(due.id, due.fire_at, now + 30_000 * 2 ** due.attempts).run()
}

/** One alarm clock for the whole site. It sleeps until the next saved time, so it costs nothing while idle. */
export class Notifier {
  constructor(private ctx: DurableObjectState, private env: Env) {}
  /** Told the time, so a database error can't leave a saved notification with no alarm. */
  async fetch(request: Request): Promise<Response> {
    await this.wakeBy(Number(await request.text()))
    return new Response('ok')
  }
  async alarm() {
    try {
      await sendNextDue(this.env)
      await this.arm()
    } catch {
      console.warn('[push] send_failed')
      await this.wakeBy(Date.now() + 60_000)
    }
  }
  private async arm() {
    const next = (await this.env.DB.prepare('SELECT MIN(fire_at) AS at FROM notifications').first<{ at: number | null }>())?.at
    if (next != null) await this.wakeBy(next)
  }
  /** Never later than an alarm already set: one saved while we were sending must keep its time. */
  private async wakeBy(at: number) {
    const set = await this.ctx.storage.getAlarm()
    if (set == null || at < set) await this.ctx.storage.setAlarm(Math.max(at, Date.now()))
  }
}

export const push = new Hono<AppEnv>()
push.use('/push/*', async (c, next) => { c.header('cache-control', 'no-store'); await next() })

/** `key` is null until VAPID_KEY is set, and the app then offers no notifications. */
push.get('/push/key', (c) => c.json({ key: vapidPublicKey(c.env.VAPID_KEY) }))

push.post('/push/device', async (c) => {
  const body = await c.req.json().catch(() => null) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null
  if (!c.env.VAPID_KEY) return c.json({ error: 'Notifications aren’t set up on this server.' }, 503)
  if (!allowedEndpoint(body?.endpoint, c.env) || !validKey(body.keys?.p256dh, 65) || !validKey(body.keys?.auth, 16)) return c.json({ error: 'This browser’s notifications aren’t supported.' }, 400)
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO push_devices (endpoint,session_hash,p256dh,auth,created_at) VALUES (?1,?2,?3,?4,?5) ON CONFLICT(endpoint) DO UPDATE SET session_hash=excluded.session_hash, p256dh=excluded.p256dh, auth=excluded.auth, created_at=excluded.created_at')
      .bind(body.endpoint, c.get('sessionHash'), body.keys!.p256dh, body.keys!.auth, Date.now()),
    c.env.DB.prepare(`DELETE FROM push_devices WHERE endpoint IN (SELECT d.endpoint FROM push_devices d JOIN sessions s ON s.token_hash=d.session_hash WHERE s.user_id=?1 ORDER BY d.created_at DESC LIMIT -1 OFFSET ${MAX_DEVICES})`).bind(c.get('user').id),
  ])
  return c.json({ ok: true })
})

push.delete('/push/device', async (c) => {
  const body = await c.req.json().catch(() => null) as { endpoint?: unknown } | null
  if (typeof body?.endpoint !== 'string') return c.json({ error: 'Invalid device.' }, 400)
  await c.env.DB.prepare('DELETE FROM push_devices WHERE endpoint=?1 AND session_hash IN (SELECT token_hash FROM sessions WHERE user_id=?2)').bind(body.endpoint, c.get('user').id).run()
  return c.json({ ok: true })
})

/** A few seconds' wait, so there's time to lock the phone or switch away. */
push.post('/push/test', async (c) => {
  const user = c.get('user')
  await scheduleNotification(c.env, { id: `test:${user.id}`, userId: user.id, title: COPY.appName, body: COPY.pushTest, fireAt: Date.now() + 5000 })
  return c.json({ ok: true })
})
