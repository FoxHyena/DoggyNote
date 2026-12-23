// pnpm extension:publish <folder>. Guide: docs/building-extensions.md
import { resolve } from 'node:path'
import { build } from './build.mjs'

const stop = (why) => { console.error(why); process.exit(1) }
const folder = resolve(process.env.INIT_CWD ?? '.', process.argv[2] ?? '.')
const key = process.env.DOGGYNOTE_EXTENSION_KEY
const site = (process.env.DOGGYNOTE_URL ?? 'https://notepad.dog').replace(/\/+$/, '')

if (!key) stop('Set DOGGYNOTE_EXTENSION_KEY to your publish key. Make one in DoggyNote: Account, then Extensions.')
const { id, ...version } = await build(folder).catch((e) => stop(e.message))

const res = await fetch(`${site}/api/extensions/${encodeURIComponent(id)}/versions`, {
  method: 'POST',
  // Never pass the key on to another address.
  redirect: 'error',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
  body: JSON.stringify(version),
}).catch((e) => stop(`Could not reach ${site}: ${e.cause?.message ?? e.message}`))
const answer = await res.json().catch(() => ({}))
if (!res.ok) stop(answer.error ?? `Publishing failed (${res.status})`)
console.log(`Published ${id}, version ${answer.version}.`)
console.log({
  on: 'It’s live. Open boards pick it up within a minute.',
  waiting: 'An admin has to approve it once: Account, then Extensions. Later versions go live by themselves.',
  off: 'An admin has turned this extension off, so nobody sees it until they turn it back on.',
}[answer.state] ?? '')
if (answer.waiting) console.log(`It asks for something new (${answer.waiting.join(', ')}). It runs without that until an admin allows it: Account, then Extensions.`)
