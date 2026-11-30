import { afterEach, expect, it, vi } from 'vitest'
import { conventions } from './conventions.ts'
import { app } from './app.ts'

const env = { CONS_FYI_CATALOG: 'enabled', CONS_FYI_BASE: 'https://fixtures.example' }
const event = { id: 'sample-2026', name: 'Sample', startDate: '2026-01-31', endDate: '2026-02-01', canceled: true, url: 'https://example.org/' }
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

it('requires authentication and leaves the provider untouched when the catalog is disabled', async () => {
  const upstream = vi.fn()
  vi.stubGlobal('fetch', upstream)
  expect((await app.request('/api/conventions?q=sample')).status).toBe(401)
  expect(await (await conventions.request('/conventions?q=sample', {}, {})).json()).toEqual({ enabled: false, results: [] })
  expect(await (await conventions.request('/conventions/sample-2026', {}, {})).json()).toEqual({ enabled: false, event: null })
  expect(upstream).not.toHaveBeenCalled()
})

it('reads good rows alongside damaged rows, and retains the last catalog after an unusable refresh', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const upstream = vi.fn().mockResolvedValueOnce(new Response([JSON.stringify(event), '{'].join('\n')))
    .mockResolvedValueOnce(new Response('<html>Feed unavailable</html>'))
  vi.stubGlobal('fetch', upstream)
  const search = async () => (await conventions.request('/conventions?q=sample', {}, env)).json()
  const expected = { enabled: true, checkedAt: Date.now(), results: [expect.objectContaining({ id: 'sample-2026', canceled: true, officialUrl: event.url })] }
  expect(await search()).toEqual(expected)
  expect(await search()).toEqual(expected)
  expect(upstream).toHaveBeenCalledTimes(1)
  vi.setSystemTime(Date.now() + 3_600_001)
  expect(await search()).toEqual(expected)
  expect(upstream).toHaveBeenCalledTimes(2)
})

it('resolves historical editions directly and distinguishes a delisted edition', async () => {
  const upstream = vi.fn().mockResolvedValueOnce(Response.json(event)).mockResolvedValueOnce(new Response(null, { status: 404 }))
  vi.stubGlobal('fetch', upstream)
  const url = '/conventions/sample-2026'
  expect(await (await conventions.request(url, {}, env)).json()).toMatchObject({ event: { id: event.id, startDate: event.startDate, endDate: event.endDate } })
  expect(upstream.mock.calls[0][0]).toBe(env.CONS_FYI_BASE + '/events/sample-2026.json')
  expect((await conventions.request(url, {}, env)).status).toBe(404)
})
