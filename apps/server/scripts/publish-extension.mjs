// Publish an extension: node publish-extension.mjs <folder>
// The folder has an extension.json: { "id": "timer", "name": "Shared timer", "height": 200, "main": "index.js" }.
// Needs only Node, so it also runs from a home server or CI. Guide: docs/publishing-extensions.md
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const stop = (why) => { console.error(why); process.exit(1) }
const folder = resolve(process.env.INIT_CWD ?? '.', process.argv[2] ?? '.')
const key = process.env.DOGGYNOTE_EXTENSION_KEY
const site = (process.env.DOGGYNOTE_URL ?? 'https://notepad.dog').replace(/\/+$/, '')

if (!key) stop('Set DOGGYNOTE_EXTENSION_KEY to your publish key. Make one in DoggyNote: Account, then Extensions.')
const about = await readFile(resolve(folder, 'extension.json'), 'utf8').then(JSON.parse).catch((e) => stop(`Could not read extension.json in ${folder}: ${e.message}`))
const main = resolve(folder, String(about?.main ?? 'index.js'))
const code = await readFile(main, 'utf8').catch(() => stop(`Could not read the code: ${main}`))
const { id, name, height } = about ?? {}
if (typeof id !== 'string' || !id) stop('extension.json needs an "id"')

const res = await fetch(`${site}/api/extensions/${encodeURIComponent(id)}/versions`, {
  method: 'POST',
  // Never pass the key on to another address.
  redirect: 'error',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
  body: JSON.stringify({ name, height, code }),
}).catch((e) => stop(`Could not reach ${site}: ${e.cause?.message ?? e.message}`))
const answer = await res.json().catch(() => ({}))
if (!res.ok) stop(answer.error ?? `Publishing failed (${res.status})`)
console.log(`Published ${id}, version ${answer.version}.`)
console.log({
  on: 'It’s live. Open boards pick it up within a minute.',
  waiting: 'An admin has to approve it once: Account, then Extensions. Later versions go live by themselves.',
  off: 'An admin has turned this extension off, so nobody sees it until they turn it back on.',
}[answer.state] ?? '')
