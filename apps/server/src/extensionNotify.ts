import { Hono } from 'hono'
import { ALARM_KEY, EXTENSION_ALARMS } from '@doggynote/core'
import { loadAccess } from './access.ts'
import { requireUser } from './auth.ts'
import type { AppEnv } from './env.ts'
import { extensionCard } from './extensionCards.ts'
import { scheduleNotifications, type Scheduled } from './push.ts'

// `dn.notify` (docs/building-extensions.md): an extension saves a time, and DoggyNote sends the
// notification, to the people who chose "Notify me" on that card and nobody else.

type Alarm = { key: string; text: string; fire_at: number }
const forPerson = (cardId: string, boardId: string, name: string, userId: string, a: Alarm): Scheduled =>
  ({ id: `ext:${cardId}:${a.key}:${userId}`, userId, boardId, cardId, title: name, body: a.text, fireAt: a.fire_at })

export const extensionNotify = new Hono<AppEnv>()

/** Set, replace or (with no `at`) cancel one of a card's notifications. For someone who can edit the board, like any other change to the card. */
extensionNotify.post('/extension-cards/:card/notify', requireUser, async (c) => {
  const id = c.req.param('card'), me = c.get('user'), now = Date.now()
  const body = await c.req.json<{ key?: unknown; at?: unknown; text?: unknown }>().catch(() => null)
  const { key, at = null } = body ?? {}, text = typeof body?.text === 'string' ? body.text.replace(/[\p{Cc}\s]+/gu, ' ').trim() : ''
  if (typeof key !== 'string' || !ALARM_KEY.test(key)) return c.json({ error: 'The key can have letters, digits and _, 40 at most' }, 400)
  if (at !== null && (typeof at !== 'number' || !Number.isInteger(at) || at <= now || at > now + EXTENSION_ALARMS.days * 86_400_000)) return c.json({ error: `The time has to be in the next ${EXTENSION_ALARMS.days} days` }, 400)
  if (at !== null && (!text || text.length > EXTENSION_ALARMS.text)) return c.json({ error: `The text needs 1 to ${EXTENSION_ALARMS.text} characters` }, 400)
  const card = c.env.VAPID_KEY ? await extensionCard(c.env, id) : null
  if (!card || !(await loadAccess(c.env.DB, me)).canEdit(card.boardId)) return c.json({ error: 'This card can’t send notifications' }, 403)
  const mine = `ext:${id}:${key}:`
  if (at === null) {
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM extension_alarms WHERE card_id=?1 AND key=?2').bind(id, key),
      c.env.DB.prepare('DELETE FROM notifications WHERE card_id=?1 AND substr(id,1,length(?2))=?2').bind(id, mine),
    ])
    return c.json({ ok: true })
  }
  const alarm = { key, text, fire_at: at }
  const [, saved] = await c.env.DB.batch([
    // Every card's old ones, so those of deleted cards don't stay for ever.
    c.env.DB.prepare('DELETE FROM extension_alarms WHERE fire_at<=?1').bind(now),
    c.env.DB.prepare(`INSERT INTO extension_alarms (card_id,key,text,fire_at) SELECT ?1,?2,?3,?4
      WHERE EXISTS (SELECT 1 FROM extension_alarms WHERE card_id=?1 AND key=?2) OR (SELECT COUNT(*) FROM extension_alarms WHERE card_id=?1)<${EXTENSION_ALARMS.waiting}
      ON CONFLICT(card_id,key) DO UPDATE SET text=excluded.text, fire_at=excluded.fire_at`).bind(id, key, text, at),
  ])
  if (!saved.meta.changes) return c.json({ error: `A card can have ${EXTENSION_ALARMS.waiting} notifications waiting at most` }, 400)
  const { results: people } = await c.env.DB.prepare('SELECT user_id FROM extension_followers WHERE card_id=?1').bind(id).all<{ user_id: string }>()
  await scheduleNotifications(c.env, people.map((p) => forPerson(id, card.boardId, card.name, p.user_id, alarm)))
  return c.json({ ok: true })
})

/** "Notify me" on a card, for whoever is signed in. Anyone who can open the board can. */
extensionNotify.post('/extension-cards/:card/follow', requireUser, async (c) => {
  const id = c.req.param('card'), me = c.get('user')
  const { on } = await c.req.json<{ on?: unknown }>().catch(() => ({ on: undefined }))
  if (on === false) {
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM extension_followers WHERE card_id=?1 AND user_id=?2').bind(id, me.id),
      c.env.DB.prepare('DELETE FROM notifications WHERE card_id=?1 AND user_id=?2').bind(id, me.id),
    ])
    return c.json({ ok: true })
  }
  const card = c.env.VAPID_KEY ? await extensionCard(c.env, id) : null
  if (on !== true || !card || !(await loadAccess(c.env.DB, me)).canRead(card.boardId)) return c.json({ error: 'This card can’t send notifications' }, 403)
  await c.env.DB.prepare('INSERT INTO extension_followers (card_id,user_id) VALUES (?1,?2) ON CONFLICT DO NOTHING').bind(id, me.id).run()
  const { results: waiting } = await c.env.DB.prepare('SELECT key,text,fire_at FROM extension_alarms WHERE card_id=?1 AND fire_at>?2').bind(id, Date.now()).all<Alarm>()
  await scheduleNotifications(c.env, waiting.map((a) => forPerson(id, card.boardId, card.name, me.id, a)))
  return c.json({ ok: true })
})
