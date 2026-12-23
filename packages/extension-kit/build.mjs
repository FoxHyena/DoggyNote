// Turns an extension's folder into the one script DoggyNote runs.
import { readFile, realpath } from 'node:fs/promises'
import { SourceMap } from 'node:module'
import { basename, resolve } from 'node:path'
import { build as bundle } from 'esbuild'

const MAX = 1024 * 1024
/** `import './style.css'` adds the styles to the page. */
const styles = {
  name: 'styles',
  setup(build) {
    build.onLoad({ filter: /\.css$/ }, async ({ path }) => {
      const { outputFiles } = await bundle({ entryPoints: [path], bundle: true, write: false, minify: true, logLevel: 'silent', loader: FILES })
      return { contents: `const style = document.createElement('style'); style.textContent = ${JSON.stringify(outputFiles[0].text)}; document.head.append(style)` }
    })
  },
}
const FILES = { ...Object.fromEntries(['.png', '.jpg', '.webp', '.gif', '.svg', '.woff2', '.mp3', '.wav'].map((type) => [type, 'dataurl'])), '.wasm': 'binary' }

/** For the preview: which of your files each line came from, so an error on the card can say so. Added without a new line, which would move the rest. */
function whereFrom(code, map) {
  const lines = {}
  code.split('\n').forEach((line, i) => {
    const at = map.findEntry(i, Math.max(0, line.search(/\S/)))
    if (at.originalSource && !at.originalSource.includes('node_modules')) lines[i + 1] = `${at.originalSource}:${at.originalLine + 1}`
  })
  return `dn.lines = ${JSON.stringify(lines)};`
}

/** `{ id, name, height, permissions, code }`, or throws an Error that says what to fix. `dev` keeps the code readable. */
export async function build(folder, { dev = false } = {}) {
  let about
  try { about = JSON.parse(await readFile(resolve(folder, 'extension.json'), 'utf8')) }
  catch (e) { throw new Error(`Could not read extension.json in ${folder}: ${e.message}`) }
  if (typeof about?.id !== 'string' || !about.id) throw new Error('extension.json needs an "id"')
  const asks = about.permissions
  if (asks !== undefined && !(Array.isArray(asks) && asks.every((p) => ['name', 'notify'].includes(p)))) throw new Error('"permissions" in extension.json can list "name" and "notify"')
  // Without symlinks, as esbuild names files, so errors say index.js and not a long way round to it.
  folder = await realpath(folder)
  const main = resolve(folder, String(about.main ?? 'index.js'))
  const make = (readable) => bundle({
    entryPoints: [main], absWorkingDir: folder, bundle: true, write: false, outfile: resolve(folder, 'extension.js'),
    format: 'iife', target: 'es2022', charset: 'utf8', jsx: 'automatic', loader: FILES, plugins: [styles],
    minify: !readable, sourcemap: readable && 'external', define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent',
  }).catch((e) => { throw new Error(e.errors?.map(({ text, location: at }) => (at ? `${at.file}:${at.line}: ${text}` : text)).join('\n') || e.message) })
  const codeOf = (result) => result.outputFiles.find((f) => f.path.endsWith('.js')).text
  let result = await make(dev), code = codeOf(result)
  // Readable code can be several times the size. If that's too big, preview exactly what would be published.
  if (dev && Buffer.byteLength(code) > MAX) { result = await make(false); code = codeOf(result) }
  if (Buffer.byteLength(code) > MAX) throw new Error(`The code is ${(Buffer.byteLength(code) / MAX).toFixed(1)} MB with everything it imports. It can be 1 MB at most.`)
  const map = result.outputFiles.find((f) => f.path.endsWith('.map'))
  // What the line numbers mean, when there's room.
  const lines = map ? whereFrom(code, new SourceMap(JSON.parse(map.text))) : ''
  if (Buffer.byteLength(lines + code) <= MAX) code = lines + code
  // Lets the browser's dev tools show your own files, when there's room for that too.
  const note = map && `\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(map.contents).toString('base64')}`
  if (note && Buffer.byteLength(code + note) <= MAX) code += note
  return { id: about.id, name: about.name ?? basename(folder), height: about.height, ...(asks && { permissions: asks }), code }
}
