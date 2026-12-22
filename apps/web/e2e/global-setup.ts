import { request, type FullConfig } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { WORKERS, authFile, portsFor } from './ports.ts'

/** Sign in as rex on each worker's own server and save the session cookie for its tests. */
export default async function globalSetup(config: FullConfig) {
  if (config.workers > WORKERS) throw new Error(`${config.workers} workers but ${WORKERS} servers. Set E2E_WORKERS=${config.workers} instead of --workers.`)
  mkdirSync('e2e/.auth', { recursive: true })
  await Promise.all(Array.from({ length: config.workers }, async (_, slot) => {
    const ctx = await request.newContext({ baseURL: `http://localhost:${portsFor(slot).app}` })
    const res = await ctx.post('/api/auth/login', { data: { username: 'rex', password: 'goodboy123' } })
    if (!res.ok()) throw new Error(`e2e login failed: ${res.status()} ${await res.text()}`)
    await ctx.storageState({ path: authFile(slot) })
    await ctx.dispose()
  }))
}
