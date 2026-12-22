import { Hono } from 'hono'
import { editionId, readEdition, type ConventionEdition } from '@doggynote/core'
import type { AppEnv } from './env.ts'
import { findIcon, storeIcon } from './conventionLogo.ts'

export const conventions = new Hono<AppEnv>()
const origin = 'https://data.cons.fyi'
const ttl = 60 * 60 * 1000
let catalog: { checkedAt: number; events: ConventionEdition[] } | undefined

async function fetchIndex(base: string) {
  const response = await fetch(base + '/current.jsonl', { signal: AbortSignal.timeout(8000) })
  if (!response.ok) throw new Error('Convention index unavailable')
  const events: ConventionEdition[] = []
  for (const line of (await response.text()).split('\n')) {
    if (!line.trim()) continue
    let value: unknown
    try { value = JSON.parse(line) } catch { continue }
    const event = readEdition(value)
    if (event) events.push(event)
  }
  if (!events.length) throw new Error('No usable convention editions')
  catalog = { events, checkedAt: Date.now() }
  return catalog
}

conventions.get('/conventions', async c => {
  if (c.env.CONS_FYI_CATALOG !== 'enabled') return c.json({ enabled: false, results: [] })
  const q = (c.req.query('q') ?? '').trim().toLowerCase().slice(0, 120)
  if (q.length < 2) return c.json({ enabled: true, results: [] })
  try {
    const available = catalog && catalog.checkedAt + ttl > Date.now() ? catalog
      : await fetchIndex(c.env.CONS_FYI_BASE ?? origin).catch(e => { if (catalog) return catalog; throw e })
    return c.json({ enabled: true, checkedAt: available.checkedAt, results: available.events.filter(e => e.name.toLowerCase().includes(q) || e.id.includes(q)).slice(0, 25) })
  } catch { return c.json({ error: 'Convention search is unavailable. You can still paste an edition link.' }, 503) }
})

conventions.get('/conventions/:id', async c => {
  const id = c.req.param('id')
  if (!editionId.test(id)) return c.json({ error: 'Invalid edition' }, 400)
  if (c.env.CONS_FYI_CATALOG !== 'enabled') return c.json({ enabled: false, event: null })
  try {
    const response = await fetch(`${c.env.CONS_FYI_BASE ?? origin}/events/${id}.json`, { signal: AbortSignal.timeout(8000) })
    if (response.status === 404) return c.json({ error: 'Edition is no longer listed.' }, 404)
    const event = response.ok && readEdition(await response.json())
    if (!event || event.id !== id) throw new Error('Missing edition')
    return c.json({ enabled: true, event, checkedAt: Date.now() })
  } catch { return c.json({ error: 'Could not refresh this edition.' }, 503) }
})

/**
 * The organizer's icon for a convention board's tile, stored as an image asset.
 * The site comes from cons.fyi's record, never from the client. `assetId` is null
 * when the site has no usable icon; the tile then keeps its paw.
 */
conventions.post('/conventions/:id/logo', async c => {
  const id = c.req.param('id')
  if (!editionId.test(id)) return c.json({ error: 'Invalid edition' }, 400)
  if (c.env.CONS_FYI_CATALOG !== 'enabled') return c.json({ assetId: null })
  try {
    const response = await fetch(`${c.env.CONS_FYI_BASE ?? origin}/events/${id}.json`, { signal: AbortSignal.timeout(8000) })
    const event = response.ok && readEdition(await response.json())
    if (!event || event.id !== id || !event.officialUrl) return c.json({ assetId: null })
    const icon = await findIcon(event.officialUrl)
    return c.json({ assetId: icon ? await storeIcon(c.env, icon, c.get('user').id) : null })
  } catch { return c.json({ error: 'Could not fetch the convention’s icon.' }, 503) }
})
