// A convention board's tile shows the con's own icon. cons.fyi has no logos, so we
// read the organizer's site: its app icon (apple-touch-icon, usually 180px) if it
// has one, else its largest favicon. The bytes are copied into R2 as an ordinary
// image asset referenced by the tile's `content.assetId`, so sharing and Inbox
// privacy treat it like any other picture, and nobody's browser hotlinks the site.

import { BROWSER_UA, decodeEntities, isFetchableUrl } from './unfurl.ts'
import type { Env } from './env.ts'

/** Smaller icons look smudged on the tile: better the paw than a blurry 16px favicon. */
export const MIN_ICON = 32
const MAX_ICON_BYTES = 512 * 1024
const MAX_HTML_BYTES = 256 * 1024
/** Never SVG: it can carry script, and these bytes are served from our origin. */
const RASTER = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/x-icon'])

export type IconCandidate = { url: string; size: number }

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of tag.matchAll(/([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '')
  return out
}

/** The page's icons, best first, ending with /favicon.ico. Pure, so it's tested without a network. */
export function iconCandidates(html: string, base: string): IconCandidate[] {
  const found: IconCandidate[] = []
  const head = html.slice(0, MAX_HTML_BYTES)
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const a = attrs(m[0])
    const rel = (a.rel ?? '').toLowerCase().split(/\s+/)
    const touch = rel.includes('apple-touch-icon') || rel.includes('apple-touch-icon-precomposed')
    if (!touch && !rel.includes('icon')) continue
    if (!a.href || /svg/i.test(a.type ?? '') || /\.svg(\?|#|$)/i.test(a.href)) continue
    let url: URL
    try { url = new URL(a.href, base) } catch { continue }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') continue
    // "180x180" or "16x16 32x32"; apple-touch-icons are 180 when unsized, favicons 32 at best.
    const sizes = (a.sizes ?? '').match(/\d+(?=x\d+)/gi)?.map(Number) ?? []
    const size = sizes.length ? Math.max(...sizes) : touch ? 180 : MIN_ICON
    found.push({ url: url.href, size })
  }
  try { found.push({ url: new URL('/favicon.ico', base).href, size: MIN_ICON }) } catch { /* bad base */ }
  const seen = new Set<string>()
  return found.sort((a, b) => b.size - a.size).filter((c) => !seen.has(c.url) && !!seen.add(c.url))
}

/** What the bytes really are, and how big (when the format says so cheaply). Null for anything we won't store. */
export function sniffIcon(bytes: Uint8Array): { type: string; size?: number } | null {
  const b = bytes, u32 = (i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { type: 'image/png', size: Math.max(u32(16), u32(20)) }
  if (b.length > 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return { type: 'image/gif', size: Math.max(b[6] | (b[7] << 8), b[8] | (b[9] << 8)) }
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: 'image/jpeg' }
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return { type: 'image/webp' }
  // ICO: reserved 0, type 1, then 16-byte directory entries whose width byte 0 means 256.
  if (b.length > 6 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) {
    const count = b[4] | (b[5] << 8)
    let size = 0
    for (let i = 0; i < count && 6 + i * 16 + 1 < b.length; i++) size = Math.max(size, b[6 + i * 16] || 256, b[6 + i * 16 + 1] || 256)
    return count ? { type: 'image/x-icon', size } : null
  }
  return null
}

async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  if (Number(res.headers.get('content-length') ?? 0) > max || !res.body) return null
  const reader = res.body.getReader(), parts: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > max) { await reader.cancel(); return null }
    parts.push(value)
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.byteLength }
  return out
}

const get = (url: string, fetcher: typeof fetch, accept: string) =>
  fetcher(url, { headers: { 'user-agent': BROWSER_UA, accept }, redirect: 'follow', signal: AbortSignal.timeout(6000) })

/** The best usable icon on the organizer's site, or null. */
export async function findIcon(site: string, fetcher: typeof fetch = fetch): Promise<{ bytes: Uint8Array; type: string } | null> {
  const target = isFetchableUrl(site)
  if (!target) return null
  let candidates: IconCandidate[]
  try {
    const page = await get(target.href, fetcher, 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8')
    const html = page.ok && (page.headers.get('content-type') ?? '').includes('html') ? await readCapped(page, MAX_HTML_BYTES * 4) : null
    candidates = iconCandidates(html ? new TextDecoder().decode(html) : '', page.url || target.href)
  } catch {
    candidates = iconCandidates('', target.href)
  }
  for (const c of candidates.slice(0, 5)) {
    try {
      const res = await get(c.url, fetcher, 'image/png,image/*;q=0.8')
      const bytes = res.ok ? await readCapped(res, MAX_ICON_BYTES) : null
      const kind = bytes && sniffIcon(bytes)
      if (kind && RASTER.has(kind.type) && (kind.size === undefined || kind.size >= MIN_ICON)) return { bytes: bytes!, type: kind.type }
    } catch { /* try the next one */ }
  }
  return null
}

/** Copy the icon into R2 as a one-size ("thumb") image asset. */
export async function storeIcon(env: Env, icon: { bytes: Uint8Array; type: string }, userId: string): Promise<string> {
  const assetId = crypto.randomUUID()
  await env.BUCKET.put(`${assetId}/thumb`, icon.bytes, { httpMetadata: { contentType: icon.type } })
  await env.DB.prepare('INSERT OR IGNORE INTO assets (id, size, mime, bytes, created_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
    .bind(assetId, 'thumb', icon.type, icon.bytes.byteLength, userId, Date.now())
    .run()
  return assetId
}
