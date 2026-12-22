// Fills a fresh local D1 + R2 folder for e2e: the real migrations, users rex (admin)
// and fido, the shared Doghouse, and the fixture stickers (NO_STICKERS=1 leaves those out).
//   node --experimental-strip-types scripts/e2e-seed.mjs <folder>
// One process for all of it: starting Wrangler once per row or file took most of a minute in CI.
import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getPlatformProxy } from 'wrangler'
import { hashPassword } from '../src/crypto.ts'
import { seedStickers } from './seed-stickers.mjs'

if (!process.argv[2]) throw new Error('Pass the folder to seed')
const cwd = fileURLToPath(new URL('..', import.meta.url)), dir = resolve(cwd, process.argv[2])
rmSync(dir, { recursive: true, force: true })
execFileSync('pnpm', ['exec', 'wrangler', 'd1', 'migrations', 'apply', 'doggynote', '--local', '--persist-to', dir], { cwd, stdio: ['ignore', 'ignore', 'inherit'] })

const proxy = await getPlatformProxy({ configPath: join(cwd, 'wrangler.toml'), persist: { path: join(dir, 'v3') }, envFiles: [] })
const { DB, BUCKET } = proxy.env
const now = Date.now()
for (const [name, password, admin] of [['rex', 'goodboy123', 1], ['fido', 'fetchfetch', 0]])
  await DB.prepare('INSERT INTO users (id, username, pw_hash, is_admin, created_at) VALUES (?1, ?2, ?3, ?4, ?5)').bind(crypto.randomUUID(), name, await hashPassword(password), admin, now).run()
// Represent an installation upgraded from the original shared workspace. Accounts
// created later through the API stay private; they never inherit these memberships.
await DB.batch([
  DB.prepare("INSERT INTO legacy_members (user_id) SELECT id FROM users WHERE username IN ('rex', 'fido')"),
  DB.prepare("UPDATE counters SET value = value + 1 WHERE name = 'seq'"),
  DB.prepare("INSERT INTO objects (id, kind, board_id, data, seq, updated_at, updated_by) VALUES ('home', 'board', NULL, ?1, (SELECT value FROM counters WHERE name = 'seq'), ?2, NULL)")
    .bind(JSON.stringify({ id: 'home', kind: 'board', parentId: null, title: 'Doghouse', icon: 'paw', color: 'none', createdAt: now }), now),
  DB.prepare("INSERT INTO board_access (board_id, owner_id, legacy) VALUES ('home', NULL, 1)"),
])
if (!process.env.NO_STICKERS) await seedStickers(DB, BUCKET)
await proxy.dispose()
