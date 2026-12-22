// pnpm extension:new <folder>: start an extension from the template.
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { basename, relative, resolve } from 'node:path'

const stop = (why) => { console.error(why); process.exit(1) }
const from = process.env.INIT_CWD ?? process.cwd()
if (!process.argv[2]) stop('Say where: pnpm extension:new ../my-timer')
const folder = resolve(from, process.argv[2])
const id = basename(folder).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '').slice(0, 40)
if (id.length < 2) stop('The folder’s name becomes the extension’s id, so it needs at least 2 letters')
await mkdir(folder, { recursive: true })
if ((await readdir(folder)).length) stop(`${folder} already has files in it. Choose a new folder.`)

await cp(new URL('./template', import.meta.url), folder, { recursive: true })
await cp(new URL('./dn.d.ts', import.meta.url), resolve(folder, 'dn.d.ts'))
const about = resolve(folder, 'extension.json')
const name = id[0].toUpperCase() + id.slice(1).replaceAll('-', ' ')
await writeFile(about, `${JSON.stringify({ ...JSON.parse(await readFile(about, 'utf8')), id, name }, null, 2)}\n`)
console.log(`Made ${name} in ${folder}\n\nTry it:  pnpm extension:dev ${relative(from, folder) || '.'}\nThen change index.js and save.`)
