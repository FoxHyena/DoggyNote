// pnpm test:changed [base]: the unit and browser tests that this branch's changes need (default base: origin/main).
// Browser tests run in Chromium, phone and tablet ones in WebKit, where the iPhone keyboard rules apply.
import { execFileSync, spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { specsFor } from '../apps/web/e2e/changed.ts'

process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).split('\n').filter(Boolean)
const [base] = git('merge-base', process.argv[2] ?? 'origin/main', 'HEAD')
const changed = [...new Set([...git('diff', '--name-only', '--no-renames', base), ...git('ls-files', '--others', '--exclude-standard')])]
const { specs, unmatched } = specsFor(changed, readdirSync('apps/web/e2e').filter((f) => f.endsWith('.spec.ts')).map((f) => `apps/web/e2e/${f}`))

const run = (args) => { const { status } = spawnSync('pnpm', args, { stdio: 'inherit' }); if (status !== 0) process.exit(status ?? 1) }
run(['exec', 'vitest', 'run', '--changed', base, '--passWithNoTests'])
if (!specs.length) { console.log('No browser tests needed.'); process.exit() }
console.log(`Browser tests: ${specs.map((s) => s.split('/').pop().replace('.spec.ts', '')).join(', ')}`)
if (unmatched.length) console.log(`No subject of their own, so only the core tests: ${unmatched.join(', ')}`)
const touch = specs.some((s) => /\/(mobile|tablet)-/.test(s)), desk = specs.some((s) => !/\/(mobile|tablet)-/.test(s))
run(['--filter', 'web', 'exec', 'playwright', 'test', ...specs.map((s) => s.replace('apps/web/e2e', '').replaceAll('.', '\\.')), '--reporter=line', '--grep-invert=@perf',
  ...(desk ? ['--project=chromium'] : []), ...(touch ? ['--project=mobile-webkit', '--project=tablet-webkit'] : [])])
