import { afterEach, expect, it, vi } from 'vitest'
import { findIcon, iconCandidates, sniffIcon } from './conventionLogo.ts'
import { conventions } from './conventions.ts'

afterEach(() => { vi.unstubAllGlobals() })

/** Just enough of a PNG for the sniffer: signature, then IHDR width and height. */
function png(size: number) {
  const b = new Uint8Array(33)
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  new DataView(b.buffer).setUint32(16, size)
  new DataView(b.buffer).setUint32(20, size)
  return b
}
/** An ICO directory with one entry per size (0 means 256). */
function ico(...sizes: number[]) {
  const b = new Uint8Array(6 + sizes.length * 16)
  b.set([0, 0, 1, 0, sizes.length, 0])
  sizes.forEach((s, i) => { b[6 + i * 16] = s % 256; b[7 + i * 16] = s % 256 })
  return b
}

it('ranks the app icon first, then sized favicons, then /favicon.ico, and never SVG', () => {
  const html = `<head>
    <link rel="icon" href="/a.png" sizes="16x16 32x32">
    <LINK REL='shortcut icon' href=b.ico>
    <link rel="icon" type="image/svg+xml" href="/logo.svg">
    <link rel="icon" href="/c.svg?v=2">
    <link rel="apple-touch-icon" href="/touch.png">
    <link rel="stylesheet" href="/site.css">
    <link rel="icon" href="javascript:alert(1)">
    <link rel="icon" href="/big.png" sizes="192x192">
  </head>`
  expect(iconCandidates(html, 'https://con.example/2027/')).toEqual([
    { url: 'https://con.example/big.png', size: 192 },
    { url: 'https://con.example/touch.png', size: 180 },
    { url: 'https://con.example/a.png', size: 32 },
    { url: 'https://con.example/2027/b.ico', size: 32 },
    { url: 'https://con.example/favicon.ico', size: 32 },
  ])
  expect(iconCandidates('', 'https://con.example/x')).toEqual([{ url: 'https://con.example/favicon.ico', size: 32 }])
})

it('reads what the bytes are and how big, and refuses anything else', () => {
  expect(sniffIcon(png(180))).toEqual({ type: 'image/png', size: 180 })
  expect(sniffIcon(ico(16, 32, 0))).toEqual({ type: 'image/x-icon', size: 256 })
  expect(sniffIcon(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toEqual({ type: 'image/jpeg' })
  expect(sniffIcon(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull()
  expect(sniffIcon(new TextEncoder().encode('<!doctype html>'))).toBeNull()
})

it('skips icons too small to look good and takes the first usable one', async () => {
  const site = '<link rel="apple-touch-icon" href="/touch.png"><link rel="icon" href="/fav.png" sizes="64x64">'
  const bodies: Record<string, Response> = {
    'https://con.example/': new Response(site, { headers: { 'content-type': 'text/html' } }),
    'https://con.example/touch.png': new Response('<html>not found</html>', { headers: { 'content-type': 'image/png' } }),
    'https://con.example/fav.png': new Response(png(16)),
    'https://con.example/favicon.ico': new Response(ico(16, 48)),
  }
  const fetcher = vi.fn(async (url: string) => bodies[url] ?? new Response('', { status: 404 })) as unknown as typeof fetch
  const icon = await findIcon('https://con.example/', fetcher)
  expect(icon?.type).toBe('image/x-icon')
  expect(await findIcon('ftp://con.example/', fetcher)).toBeNull()
})

it('fetches the site named by cons.fyi, not the client, and answers null without one', async () => {
  const upstream = vi.fn(async () => Response.json({ id: 'sample-2026', name: 'Sample', startDate: '2026-01-31', endDate: '2026-02-01' }))
  vi.stubGlobal('fetch', upstream)
  const env = { CONS_FYI_CATALOG: 'enabled', CONS_FYI_BASE: 'https://fixtures.example' }
  const res = await conventions.request('/conventions/sample-2026/logo', { method: 'POST' }, env)
  expect(await res.json()).toEqual({ assetId: null })
  expect(upstream).toHaveBeenCalledTimes(1)
  expect((await conventions.request('/conventions/Not_An_Id/logo', { method: 'POST' }, env)).status).toBe(400)
  expect(await (await conventions.request('/conventions/sample-2026/logo', { method: 'POST' }, {})).json()).toEqual({ assetId: null })
})
