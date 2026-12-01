import { afterEach, expect, it, vi } from 'vitest'
import { apiRaw, setExpectedAccount } from './api.ts'

afterEach(() => {
  setExpectedAccount(null)
  vi.unstubAllGlobals()
})

it('pins API requests to their editor or capture account and leaves session discovery unbound', async () => {
  const accounts: (string | null)[] = []
  vi.stubGlobal('fetch', async (_input: unknown, init: RequestInit) => {
    accounts.push(new Headers(init.headers).get('x-doggynote-account'))
    return new Response('{}', { headers: { 'content-type': 'application/json' } })
  })
  setExpectedAccount('editor')
  await apiRaw('/api/sync?since=0')
  await apiRaw('/api/sync', { method: 'POST', json: { changes: [] } })
  await apiRaw('/api/assets/asset/full', { method: 'PUT', account: 'capture', body: new Blob() })
  await apiRaw('/api/auth/logout', { method: 'POST' })
  await apiRaw('/api/me', { account: null })
  expect(accounts).toEqual(['editor', 'editor', 'capture', 'editor', null])
})
