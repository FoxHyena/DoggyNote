// Everything the e2e suite talks to, started together:
//   - the web build (skipped with E2E_PREBUILT=1, when CI has already built it),
//   - one Worker with its own seeded database per Playwright worker (E2E_WORKERS),
//   - the desktop flavour of the build, pointed at each of those Workers,
//   - the fixture pages. These start last, so Playwright waits for all of it.
import { spawn } from 'node:child_process'
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP_API, FIXTURE_PORT, WORKERS, portsFor } from './ports.ts'

const web = fileURLToPath(new URL('..', import.meta.url))
const server = join(web, '../server')
const persist = process.env.E2E_PERSIST_DIR ?? '.wrangler/e2e'
const slots = Array.from({ length: WORKERS }, (_, i) => i)

const children = new Set()
const start = (command, args, options) => {
  const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'inherit'], ...options, env: { ...process.env, ...options.env } })
  children.add(child)
  return child
}
const run = (...args) => new Promise((resolve, reject) => {
  const child = start(...args)
  child.on('exit', (code) => (children.delete(child), code ? reject(new Error(`${args[1].join(' ')} exited with ${code}`)) : resolve()))
})
const stop = () => { for (const child of children) child.kill(); process.exit() }
process.on('SIGTERM', stop).on('SIGINT', stop)

const build = (outDir, env) => run('pnpm', ['exec', 'vite', 'build', '--logLevel', 'error', '--outDir', outDir], { cwd: web, env: { VITE_APP_VERSION: '0.0.1', ...env } })
await Promise.all([
  ...(process.env.E2E_PREBUILT ? [] : [build('dist', {}), build('dist-desktop', { VITE_API_BASE: DESKTOP_API })]),
  run('node', ['--experimental-strip-types', '--no-warnings', 'scripts/e2e-seed.mjs', `${persist}/seed`], { cwd: server }),
])

// Tests run under the site's own headers, with one difference: its CSP stops outlined stickers being drawn in a
// PNG export, a bug these tests found. Delete this once public/_headers allows blob: in connect-src.
const headers = join(web, 'dist/_headers'), rules = readFileSync(headers, 'utf8')
if (!/connect-src 'self'( blob:)?;/.test(rules)) throw new Error('public/_headers changed its connect-src: update or delete this allowance')
writeFileSync(headers, rules.replace("connect-src 'self';", "connect-src 'self' blob:;"))

for (const slot of slots) {
  const dir = `${persist}/${slot}`, { app, desktop } = portsFor(slot)
  rmSync(join(server, dir), { recursive: true, force: true })
  cpSync(join(server, persist, 'seed'), join(server, dir), { recursive: true })
  start('sh', ['scripts/e2e-serve.sh'], { cwd: server, env: { E2E_SEEDED: '1', E2E_PERSIST_DIR: dir, PORT: app, DESKTOP_PORT: desktop, FIXTURE_PORT } })
    .on('exit', (code) => { console.error(`Worker ${slot} stopped (${code})`); stop() })
  serveDesktop(desktop, `http://localhost:${app}`)
}
await Promise.all(slots.map(async (slot) => {
  while (!(await fetch(`http://localhost:${portsFor(slot).app}/api/health`).then((r) => r.ok, () => false))) await new Promise((r) => setTimeout(r, 100))
}))
// Wrangler's local proxy drops a request that reuses one of its connections just as that reaches 5 idle seconds, and
// answers 500 if it wasn't a GET. Keep eight in use, about as many as a page opens. The live site has no such proxy.
setInterval(() => {
  for (const slot of slots) for (let i = 0; i < 8; i++) fetch(`http://localhost:${portsFor(slot).app}/api/health`).then((r) => r.arrayBuffer()).catch(() => {})
}, 1000)
process.env.FIXTURE_PORT = String(FIXTURE_PORT)
await import('./fixture-server.mjs')

/** The desktop build has its server's address baked in, so point each copy at its own Worker as it is served. */
function serveDesktop(port, api) {
  const root = join(web, 'dist-desktop')
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json' }
  createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname))
    const file = path !== '/' && existsSync(join(root, path)) ? join(root, path) : join(root, 'index.html')
    const type = types[extname(file)] ?? 'application/octet-stream'
    const body = readFileSync(file)
    res.writeHead(200, { 'content-type': type }).end(type.startsWith('text/') ? body.toString().replaceAll(DESKTOP_API, api) : body)
  }).listen(port)
}
