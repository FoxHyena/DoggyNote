// pnpm extension:dev <folder>: try an extension on a local board, as two people side by side.
// Everything is local and starts empty each time. Saving a file updates both within a second.
//
// It runs the real server and the real app, and publishes to them the usual way, so what works here
// works on the site. Each person gets a port of their own, which signs them in.
import { spawn } from 'node:child_process'
import { watch } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { basename, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { build } from './build.mjs'

const stop = (why) => { console.error(why); process.exit(1) }
const { values, positionals } = parseArgs({ allowPositionals: true, options: { port: { type: 'string', default: '5200' } } })
const repo = fileURLToPath(new URL('../..', import.meta.url)), folder = resolve(process.env.INIT_CWD ?? '.', positionals[0] ?? '.')
await stat(join(folder, 'extension.json')).catch(() => stop(`There’s no extension.json in ${folder}. Start one with: pnpm extension:new <folder>`))
const PORT = Number(values.port), SERVER = PORT + 3
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65532) stop('--port needs a number from 1024 to 65532')
// Extensions get an address of their own here too, as they do on the site.
const PAGES = `http://localhost:${SERVER}/api`
// Accounts that exist only in this throwaway database (apps/server/scripts/e2e-seed.mjs).
const people = [{ name: 'Rex', port: PORT + 1, login: { username: 'rex', password: 'goodboy123' } }, { name: 'Fido', port: PORT + 2, login: { username: 'fido', password: 'fetchfetch' } }]

// ---- the pages -------------------------------------------------------------------

const watchers = new Set()
let news = { ready: false, status: 'Starting. This can take a minute…', error: '' }
function tell(change) {
  news = { ...news, ...change }
  for (const res of watchers) res.write(`data: ${JSON.stringify(news)}\n\n`)
}
function events(req, res) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
  res.write(`data: ${JSON.stringify(news)}\n\n`)
  watchers.add(res)
  req.on('close', () => watchers.delete(res))
}
const listen = (server, port) => new Promise((done) => {
  server.once('error', (e) => stop(e.code === 'EADDRINUSE' ? `Port ${port} is already in use. Try another: --port ${PORT + 10}` : e.message))
  server.listen(port, 'localhost', done)
})

const together = await readFile(new URL('./together.html', import.meta.url), 'utf8')
await listen(createServer((req, res) => {
  if (req.url === '/events') return events(req, res)
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(together.replace('PEOPLE', JSON.stringify(people.map(({ name, port }) => ({ name, address: `http://localhost:${port}/#/b/home` })))))
}), PORT)

/** In the app's page: have it check for the new version now, not within a minute. */
const IN_APP = `localStorage.setItem('doggynote.extensions.dev', '1')
new EventSource('/kit-events').onmessage = () => document.dispatchEvent(new Event('visibilitychange'))`
for (const person of people) {
  /** Pass a request on to the local server as this person. */
  const pass = (req) => request({ host: '127.0.0.1', port: SERVER, method: req.method, path: req.url, headers: {
    ...req.headers, host: `localhost:${SERVER}`, cookie: person.cookie ?? '', 'accept-encoding': 'identity', ...(req.headers.origin && { origin: `http://localhost:${SERVER}` }),
  } })
  const server = createServer((req, res) => {
    if (req.url === '/kit-events') return events(req, res)
    if (req.url === '/kit.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(IN_APP)
    const onward = pass(req).on('error', () => { if (!res.headersSent) res.writeHead(502); res.end() }).on('response', (answer) => {
      const headers = { ...answer.headers }, page = headers['content-type']?.includes('text/html')
      delete headers['set-cookie']
      // The site's own rules, except for where extensions come from and who may show the app in a frame.
      if (headers['content-security-policy'] && !req.url.startsWith('/api/')) headers['content-security-policy'] = headers['content-security-policy'].replace(/frame-src [^;]*/, `frame-src 'self' ${PAGES}/x/`).replace("frame-ancestors 'none'", `frame-ancestors http://localhost:${PORT}`)
      if (!page) { res.writeHead(answer.statusCode, headers); answer.pipe(res); return }
      delete headers['content-length']; delete headers.etag
      headers['cache-control'] = 'no-store'
      res.writeHead(answer.statusCode, headers)
      answer.setEncoding('utf8').toArray().then((parts) => res.end(parts.join('').replace('<head>', '<head><script src="/kit.js"></script>')), () => res.end())
    })
    req.pipe(onward)
  })
  // The board's live connection.
  server.on('upgrade', (req, socket, head) => {
    const end = () => socket.destroy()
    socket.on('error', end)
    pass(req).on('error', end).on('response', end).on('upgrade', (answer, onward, first) => {
      onward.on('error', end).on('close', end)
      socket.on('close', () => onward.destroy())
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(answer.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`)
      socket.write(first); onward.write(head)
      socket.pipe(onward).pipe(socket)
    }).end()
  })
  await listen(server, person.port)
}

// ---- the local server ------------------------------------------------------------

/** When anything in these was last changed. */
async function newest(...paths) {
  const times = await Promise.all(paths.map(async (path) => {
    const at = await stat(path).catch(() => null)
    if (!at?.isDirectory()) return at?.mtimeMs ?? 0
    return newest(...(await readdir(path)).filter((name) => name !== 'node_modules').map((name) => join(path, name)))
  }))
  return Math.max(0, ...times)
}
const children = new Set()
/** Run a command, keeping what it prints for if it fails. */
function start(command, args, options) {
  // A group of its own, so stopping it also stops what it started.
  const child = spawn(command, args, { cwd: repo, detached: true, stdio: ['ignore', 'pipe', 'pipe'], ...options })
  let printed = ''
  for (const out of [child.stdout, child.stderr]) out.on('data', (data) => { printed = (printed + data).slice(-4000) })
  children.add(child)
  const ended = new Promise((done) => child.on('error', (e) => { printed += e.message; done(1) }).on('exit', (code) => { children.delete(child); done(code) }))
  return { ended, printed: () => printed }
}
process.on('exit', () => { for (const child of children) { try { process.kill(-child.pid) } catch { /* already gone */ } } })
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(0))

const web = join(repo, 'apps/web'), built = await newest(join(web, 'dist/index.html'))
if (built < await newest(join(web, 'src'), join(web, 'public'), join(web, 'index.html'), join(repo, 'packages/core/src'), join(repo, 'packages/theme/src'))) {
  console.log('Building DoggyNote. Only needed after it changes…')
  const app = start('pnpm', ['--filter', 'web', 'exec', 'vite', 'build'], { env: { ...process.env, VITE_APP_VERSION: '0.0.1' } })
  if (await app.ended) stop(`${app.printed()}\nDoggyNote didn’t build.`)
}
console.log('Starting a local DoggyNote…')
const local = start('pnpm', ['--filter', 'server', 'e2e:serve'], { env: { ...process.env, PORT: String(SERVER), EXTENSIONS_URL: PAGES, NO_STICKERS: '1', E2E_PERSIST_DIR: `.wrangler/extension-dev-${PORT}` } })
let stopped = false
local.ended.then(() => { stopped = true })
const site = `http://127.0.0.1:${SERVER}`
for (const started = Date.now(); !await fetch(`${site}/api/health`).then((r) => r.ok, () => false);) {
  if (stopped || Date.now() - started > 120_000) stop(`${local.printed()}\nThe local DoggyNote didn’t start.`)
  await new Promise((done) => setTimeout(done, 200))
}
local.ended.then(() => stop(`${local.printed()}\nThe local DoggyNote stopped.`))

async function call(path, body, headers = { cookie: people[0].cookie }) {
  for (let tries = 0; ; tries++) {
    const res = await fetch(`${site}/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-doggynote-protocol': '4', ...headers }, body: JSON.stringify(body) })
    // Someone else saved to the board at the same moment.
    if (res.status === 409 && tries < 10) continue
    const answer = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(answer.error ?? `${path} failed (${res.status})`)
    return { answer, cookie: res.headers.get('set-cookie')?.split(';')[0] }
  }
}
for (const person of people) person.cookie = (await call('auth/login', person.login, {})).cookie
const { token } = (await call('extension-key', {})).answer

// ---- the extension ---------------------------------------------------------------

const card = crypto.randomUUID()
let last = '', onBoard = ''
async function update() {
  try {
    const { id, ...version } = await build(folder, { dev: true }), now = JSON.stringify([id, version])
    if (now !== last) {
      const { answer } = await call(`extensions/${id}/versions`, version, { authorization: `Bearer ${token}` })
      // In the preview, what it asks for is allowed.
      await call(`extensions/${id}/on`, { allow: version.permissions ?? [] })
      const content = { extension: id, height: version.height ?? 160 }
      if (onBoard !== JSON.stringify(content)) {
        await call('sync', { changes: [{ id: card, patch: onBoard ? { content } : { id: card, kind: 'card', boardId: 'home', type: 'extension', x: 0, y: 0, w: 320, h: content.height, z: 1, color: 'none', columnId: null, createdAt: Date.now(), content } }] })
        onBoard = JSON.stringify(content)
      }
      last = now
      const status = `${version.name}, updated ${new Date().toLocaleTimeString()}`
      console.log(`${status} (${Math.ceil(Buffer.byteLength(version.code) / 1024)} KB, change ${answer.version})`)
      tell({ status, error: '' })
    } else if (news.error) tell({ error: '' })
  } catch (e) {
    console.error(`\n${e.message}\n`)
    tell({ error: e.message })
  }
}
// One at a time, and once more if something changed meanwhile.
let running = false, again = false, soon
async function changed() {
  if (running) { again = true; return }
  running = true
  do { again = false; await update() } while (again)
  running = false
}
await changed()
tell({ ready: true })
watch(folder, { recursive: true }, (_, name) => {
  if (name?.split(sep).some((part) => part === 'node_modules' || part.startsWith('.'))) return
  clearTimeout(soon)
  soon = setTimeout(changed, 80)
})
console.log(`\nReady: http://localhost:${PORT}\n\nTwo people, side by side. Double-click the card to use it. Save a file in ${basename(folder)} to update both.\nPress Ctrl+C to stop.`)
