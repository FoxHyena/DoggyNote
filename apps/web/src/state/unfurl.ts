import type { Card, Id } from '@doggynote/core'
import { API_BASE, ApiError, api, apiRaw, isShareViewer } from './api.ts'
import * as doc from './doc.ts'

export type Unfurled = { title?: string; description?: string; image?: string; siteName?: string }

const inFlight = new Set<string>()

/** Fetch a link card's title/description/image through the Worker. Not an undo step. */
export async function unfurl(id: Id, opts: { keepStatusOnError?: boolean } = {}) {
  const card = doc.getCard(id) as Card<'link'> | undefined
  if (card?.type !== 'link' || !doc.canWriteObject(card)) return
  const url = card.content.url
  const requestKey = JSON.stringify([id, url])
  if (inFlight.has(requestKey)) return
  inFlight.add(requestKey)
  const currentCard = () => {
    const cur = doc.getCard(id) as Card<'link'> | undefined
    return cur?.type === 'link' && cur.content.url === url && !cur.deletedAt && !cur.purged && doc.canWriteObject(cur) ? cur : undefined
  }
  try {
    const meta = await api<Unfurled>(`/api/unfurl?url=${encodeURIComponent(url)}`)
    const cur = currentCard()
    if (cur) doc.silent({ [id]: { content: { ...cur.content, ...meta, title: meta.title || cur.content.title, status: 'ok' } } as Partial<Card> })
  } catch (err) {
    // A reload cuts a lookup off with the same error as an unreachable server. A page that is closing doesn't outlive
    // this wait, so its card stays pending and is looked up again next time.
    if (!(err instanceof ApiError)) await new Promise((resolve) => setTimeout(resolve, 1000))
    const cur = currentCard()
    // Offline: leave it pending so it retries next time the card mounts.
    if (cur && navigator.onLine && !opts.keepStatusOnError) doc.silent({ [id]: { content: { ...cur.content, status: 'error' } } as Partial<Card> })
    console.warn('[doggynote] unfurl failed', err)
  } finally {
    inFlight.delete(requestKey)
  }
}

const retried = new Set<Id>()

/**
 * A preview that came back with no title and no image (the site served the
 * Worker a bare page) gets one more try per session. A failure keeps it as is.
 */
export function retryEmptyPreview(id: Id) {
  if (retried.has(id)) return
  retried.add(id)
  void unfurl(id, { keepStatusOnError: true })
}

const proxied = new Map<string, Promise<string | null>>()

/**
 * Some sites refuse to serve their preview image to a browser on another
 * origin. The Worker fetches it for signed-in people; we show it from a blob.
 * Resolves null when there's no session (the share viewer) or the proxy fails.
 */
export function proxiedImage(url: string): Promise<string | null> {
  if (isShareViewer() || !/^https?:/.test(url)) return Promise.resolve(null)
  try {
    if (new URL(url).origin === new URL(API_BASE || location.origin).origin) return Promise.resolve(null)
  } catch {
    return Promise.resolve(null)
  }
  let p = proxied.get(url)
  if (!p) {
    p = apiRaw(`/api/proxy-image?url=${encodeURIComponent(url)}`)
      .then(async (res) => URL.createObjectURL(await res.blob()))
      .catch(() => null)
    proxied.set(url, p)
  }
  return p
}
