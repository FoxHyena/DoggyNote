// The Worker with its web build on a fresh local D1 + R2 with test users (see e2e-seed.mjs).
// PORT picks the port (default 8787; the e2e suite uses its own). DESKTOP_PORT is the
// origin the desktop-flavour test build is served from. FIXTURE_PORT is the fake TMDB
// (web/e2e/fixture-server.mjs). E2E_SEEDED=1 serves E2E_PERSIST_DIR and the Worker in its bundle folder as they are.
// By hand: build the web app first, and start this again after changing the Worker.
//
// This runs the same runtime as `wrangler dev`, without the proxy that sits in front of it there. That proxy
// drops a request that reuses one of its connections just as that reaches 5 idle seconds, which failed tests.
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unstable_getMiniflareWorkerOptions as workerSettings } from 'wrangler'

// Wrangler's own copy, so the versions always match.
const { Miniflare, convertV4MiniflareOptions } = createRequire(createRequire(import.meta.url).resolve('wrangler'))('miniflare')

const cwd = fileURLToPath(new URL('..', import.meta.url))
const { PORT = '8787', DESKTOP_PORT = '4174', FIXTURE_PORT = '5180', E2E_PERSIST_DIR = '.wrangler/e2e' } = process.env
const dir = resolve(cwd, E2E_PERSIST_DIR)
const bundle = join(dir, 'bundle')
if (!process.env.E2E_SEEDED) {
  execFileSync('node', ['--experimental-strip-types', '--no-warnings', 'scripts/e2e-seed.mjs', dir], { cwd, stdio: 'inherit' })
  execFileSync('pnpm', ['exec', 'wrangler', 'deploy', '--dry-run', '--outdir', bundle], { cwd, stdio: ['ignore', 'ignore', 'inherit'] })
}

const fixtures = `http://localhost:${FIXTURE_PORT}`
const { workerOptions } = workerSettings(join(cwd, 'wrangler.toml'), undefined, { envFiles: [] })
const { modulesRules, ...settings } = workerOptions
const mf = new Miniflare(convertV4MiniflareOptions({
  host: 'localhost',
  port: Number(PORT),
  resourcePersistencePath: join(dir, 'v3'),
  workers: [{
    ...settings,
    name: 'doggynote',
    modulesRoot: bundle,
    modules: readdirSync(bundle).filter((f) => f.endsWith('.js')).map((f) => ({ type: 'ESModule', path: join(bundle, f) })),
    bindings: {
      ...settings.bindings,
      ALLOWED_ORIGINS: `tauri://localhost,http://localhost:${DESKTOP_PORT}`,
      DEV_DIAG: '1',
      // Another origin than the app's, as on the site.
      EXTENSIONS_URL: process.env.EXTENSIONS_URL ?? `http://127.0.0.1:${PORT}/api`,
      MIN_CLIENT: '0.0.0',
      ASSET_TOKEN_SECRET: 'e2e-only-not-a-real-secret',
      CONS_FYI_CATALOG: 'enabled',
      CONS_FYI_BASE: `${fixtures}/conventions`,
      TMDB_TOKEN: 'e2e-tmdb-token',
      TMDB_BASE: `${fixtures}/tmdb/3`,
      TMDB_IMAGE_BASE: `${fixtures}/tmdb-img`,
      VAPID_KEY: execFileSync('node', ['scripts/vapid-key.mjs'], { cwd, encoding: 'utf8' }).trim(),
      TELEGRAM_BOT_TOKEN: 'fixture-only-never-sent',
      TELEGRAM_BOT_USERNAME: 'DoggyNoteFixtureBot',
      TELEGRAM_WEBHOOK_SECRET: 'e2e-sticker-webhook',
    },
  }],
}))
const stop = () => mf.dispose().finally(() => process.exit())
process.on('SIGTERM', stop).on('SIGINT', stop)
console.log(`Ready on ${await mf.ready}`)
