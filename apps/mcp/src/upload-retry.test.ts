import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'

const handlers = vi.hoisted(() => new Map<string, (input: unknown) => Promise<{ isError?: boolean; structuredContent?: Record<string, unknown> }>>())
vi.mock('@modelcontextprotocol/sdk/server/mcp.js', () => ({
  McpServer: class {
    registerTool(name: string, _schema: unknown, handler: (input: unknown) => Promise<{ isError?: boolean }>) { handlers.set(name, handler) }
    async connect() {}
  },
}))

it('retries an interrupted folder without staging a partial grid or fetching the board contents', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dn-mcp-retry-'))
  vi.stubEnv('DOGGYNOTE_URL', 'http://localhost')
  vi.stubEnv('DOGGYNOTE_TOKEN', 'test-token')
  const stored = new Map<string, Set<string>>()
  const proposals: { operations: unknown[]; placeImagesBelowBoard?: string | false }[] = []
  let interrupted = true
  const reads: string[] = []
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    const path = new URL(url).pathname.replace('/api/agent/', '')
    if (options.method === 'GET') { reads.push(url); return Response.json({ board: {} }) }
    if (path === 'uploads') {
      const { assetId } = JSON.parse(String(options.body)) as { assetId: string }
      if (!stored.has(assetId)) stored.set(assetId, new Set())
      return Response.json({ stored: [...stored.get(assetId)!] })
    }
    if (path.startsWith('assets/')) {
      const [, id, size] = path.split('/')
      if (size === 'medium' && interrupted) { interrupted = false; return Response.json({ error: 'Temporary failure' }, { status: 503 }) }
      stored.get(id)!.add(size)
      return Response.json({ ok: true })
    }
    if (path === 'proposals') { proposals.push(JSON.parse(String(options.body))); return Response.json({ id: 'proposal' }) }
    throw new Error('Unexpected request')
  })
  try {
    for (const [i, color] of ['red', 'blue'].entries()) {
      const bytes = await sharp({ create: { width: 20, height: 15, channels: 3, background: color } }).png().toBuffer()
      await writeFile(join(dir, `${i}.png`), bytes)
    }
    await writeFile(join(dir, 'unreadable.png'), 'not a picture')
    await import('./index.ts')
    const upload = handlers.get('upload_images')!
    const args = { boardId: 'board', paths: [dir], columns: 2, cardWidth: 100, captions: 'none', recursive: false, x: -10, y: 20, idempotencyKey: 'same-grid' }
    expect((await upload(args)).isError).toBe(true)
    expect(proposals).toHaveLength(0)
    const result = await upload(args)
    expect(result.structuredContent).toMatchObject({ id: 'proposal', skipped: [{ path: join(dir, 'unreadable.png') }] })
    expect(proposals).toHaveLength(1)
    expect(proposals[0].operations).toHaveLength(2)
    expect(proposals[0].placeImagesBelowBoard).toBe(false)
    expect(reads.every(url => url.endsWith('/boards/board?metadata=1'))).toBe(true)
  } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); await rm(dir, { recursive: true }) }
})
