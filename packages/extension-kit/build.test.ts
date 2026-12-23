import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { page } from '../../apps/server/src/extensionPage.ts'
import { build } from './build.mjs'

let folder = ''
const files = (list: Record<string, string>) => Promise.all(Object.entries(list).map(([name, text]) => writeFile(join(folder, name), text)))
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), 'extension-kit-')) })
afterEach(() => rm(folder, { recursive: true }))

test('turns several files, styles and pictures into one script', async () => {
  await files({
    'extension.json': '{ "id": "jar", "name": "Jar", "height": 200, "main": "main.ts" }',
    'main.ts': `import './look.css'\nimport { word } from './word'\nimport dot from './dot.svg'\nconst both: string = word + dot\nconsole.log(both)`,
    'word.ts': `export const word = 'bone'`,
    'look.css': 'p { color: var(--text) }',
    'dot.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
  })
  const { code, ...about } = await build(folder)
  expect(about).toEqual({ id: 'jar', name: 'Jar', height: 200 })
  expect(code).toContain('bone')
  expect(code).toContain('data:image/svg+xml')
  expect(code).toContain('p{color:var(--text)}')
  expect(code).not.toMatch(/\bimport\b|\bexport\b/)
  // The preview keeps names readable and shows the original files in dev tools.
  const preview = (await build(folder, { dev: true })).code
  expect(preview).toContain('sourceMappingURL=data:')
  // And says where each line came from, by the name you gave the file.
  expect(preview).toContain('"main.ts:4"')
})

test('passes on what it asks for', async () => {
  await files({ 'extension.json': '{ "id": "jar", "permissions": ["notify"] }', 'index.js': 'dn.on()' })
  expect(await build(folder)).toMatchObject({ permissions: ['notify'] })
  await files({ 'extension.json': '{ "id": "jar", "permissions": ["email"] }' })
  await expect(build(folder)).rejects.toThrow('can list "name" and "notify"')
})

test('says what to fix', async () => {
  await expect(build(folder)).rejects.toThrow('Could not read extension.json')
  await files({ 'extension.json': '{ "name": "Jar" }' })
  await expect(build(folder)).rejects.toThrow('needs an "id"')
  await files({ 'extension.json': '{ "id": "jar" }', 'index.js': 'const a = 1\nconst = 2' })
  await expect(build(folder)).rejects.toThrow(/^index\.js:2: /)
  await files({ 'index.js': `import x from 'not-installed'\nx()` })
  await expect(build(folder)).rejects.toThrow('Could not resolve "not-installed"')
  await files({ 'index.js': `console.log('${'x'.repeat(1024 * 1024)}')` })
  await expect(build(folder)).rejects.toThrow('It can be 1 MB at most')
})

test('dn.d.ts describes everything in dn', async () => {
  const described = [...(await readFile(new URL('./dn.d.ts', import.meta.url), 'utf8')).split('declare module')[0]!.matchAll(/^ {2}(?:readonly )?(\w+)[(:]/gm)].map((m) => m[1])
  const bridge = page('', '').match(/const dn = (\{[\s\S]*?\n\})/)![1]!
  const real = Object.keys(new Function(`return ${bridge}`)() as object)
  // Used by the page around the extension, not by the extension.
  expect(described.sort()).toEqual(real.filter((name) => !['send', 'clock'].includes(name)).sort())
})

test('the preview takes anything that can be published', async () => {
  // Under 1 MB once made small, and over it while still readable.
  const code = Array.from({ length: 6000 }, (_, i) => `globalThis.f${i} = function aLongAndHelpfulName(firstArgument, secondArgument) {\n  const intermediateResult = firstArgument + secondArgument\n  return intermediateResult * ${i}\n}`).join('\n')
  await files({ 'extension.json': '{ "id": "jar" }', 'index.js': `${code}\n// end`.replace(/ {2}/g, '      ') + '\nconst note = "' + 'y'.repeat(100_000) + '"\nconsole.log(note)' })
  expect((await build(folder)).code.length).toBeLessThan(1024 * 1024)
  const preview = await build(folder, { dev: true })
  expect(Buffer.byteLength(preview.code)).toBeLessThanOrEqual(1024 * 1024)
})

test('the preview leaves out line numbers when they’re what makes it too big', async () => {
  // Readable code just under 1 MB, in short lines that each need a note.
  const lines = Array.from({ length: 20_000 }, (_, i) => `globalThis.value${i} = ${i} + 1`).join('\n')
  await files({ 'extension.json': '{ "id": "jar" }', 'index.js': lines })
  const preview = await build(folder, { dev: true })
  expect(Buffer.byteLength(preview.code)).toBeLessThanOrEqual(1024 * 1024)
  expect(preview.code).toContain('globalThis.value19999 = 19999 + 1')
})
