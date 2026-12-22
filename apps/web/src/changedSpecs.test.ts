import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { CORE, TOPICS, specsFor } from '../e2e/changed.ts'

const specs = readdirSync(fileURLToPath(new URL('../e2e/', import.meta.url))).filter((f) => f.endsWith('.spec.ts')).map((f) => `apps/web/e2e/${f}`)
const names = (...changed: string[]) => specsFor(changed, specs).specs.map((s) => s.split('/').pop()!.replace('.spec.ts', ''))

describe('pnpm test:changed', () => {
  it('has no topic whose specs are gone', () => {
    for (const [files, named = files] of TOPICS) expect(specs.filter((s) => named.test(s.split('/').pop()!)), String(files)).not.toEqual([])
    expect(specs.filter((s) => CORE.test(s))).toHaveLength(4)
  })
  it('picks the specs about what changed, and always the core ones', () => {
    expect(names('apps/web/src/cards/TodoCard.tsx')).toEqual(expect.arrayContaining(['todos', 'mobile-todos', 'cards', 'sync']))
    expect(names('apps/server/src/shares.ts')).toContain('share')
    expect(names('apps/web/src/state/undiscovered.ts')).toEqual(['canvas', 'cards', 'mobile-editing', 'sync'])
  })
  it('gives anything it does not recognise the core specs, and says so', () => {
    for (const file of ['apps/web/e2e/helpers.ts', 'apps/web/playwright.config.ts', 'pnpm-lock.yaml', 'apps/server/wrangler.toml']) {
      expect(names(file)).toEqual(['canvas', 'cards', 'mobile-editing', 'sync'])
      expect(specsFor([file], specs).unmatched).toEqual([file])
    }
  })
  it('runs a changed spec by itself, and nothing for writing', () => {
    expect(names('apps/web/e2e/grid.spec.ts')).toEqual(['grid'])
    expect(names('docs/testing.md', 'README.md')).toEqual([])
  })
})
