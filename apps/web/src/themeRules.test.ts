import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { themeCss } from '@doggynote/theme'
import { describe, expect, it } from 'vitest'

// The layout e2e tests run in one theme. That is enough only while the theme can't move anything, which this keeps true:
// a theme sets colours, and rules for one theme change only how things are painted.
const PAINT = new Set(['background', 'background-color', 'border-color', 'box-shadow', 'color', 'fill', 'filter', 'opacity', 'outline-color', 'stroke', 'text-shadow'])
const ALLOWED: Record<string, string[]> = {
  // The guides show one of two screenshots; guides.spec.ts opens them in both themes.
  'docs/docs.css': ['display'],
  // Every ink card, in either theme, lets clicks through; the light selector is listed only to win over the light card shadow.
  'cards/sketch.css': ['pointer-events'],
}
// Code that knows the theme, all of it to pick a colour. Adding a file here? Check that it can't change a size or a place.
const READS_THEME = ['canvas/LodLayer.tsx', 'cards/ExtensionCard.tsx', 'drawing/BoardInk.tsx', 'state/realtime.ts', 'ui/ColorDots.tsx', 'ui/Labels.tsx']

const src = fileURLToPath(new URL('.', import.meta.url))
const all = readdirSync(src, { recursive: true, encoding: 'utf8' })
const files = all.filter((f) => f.endsWith('.css'))

const themed = (css: string) => {
  const found: string[] = []
  for (const [, selector, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selector!.includes('data-theme')) continue
    for (const line of body!.split(';')) if (line.includes(':')) found.push(line.slice(0, line.indexOf(':')).trim())
  }
  return found
}

describe('themes only change paint', () => {
  it('finds the rules it is meant to check', () => {
    expect(themed(':root[data-theme="light"] .a, .b { width: 2px; color: red }')).toEqual(['width', 'color'])
    expect(files.flatMap((f) => themed(readFileSync(src + f, 'utf8'))).length).toBeGreaterThan(4)
  })
  for (const file of files) it(file, () => {
    const css = readFileSync(src + file, 'utf8')
    expect(css, 'use data-theme, so the app’s own setting decides').not.toContain('prefers-color-scheme')
    expect(css, 'write theme rules flat, so this test can read them').not.toMatch(/data-theme[^{}]*\{[^{}]*\{/)
    expect(themed(css).filter((p) => !PAINT.has(p))).toEqual(ALLOWED[file] ?? [])
  })
  it('only code that picks a colour reads the theme', () => {
    const readers = all.filter((f) => /\.tsx?$/.test(f) && !/\.test\.|^concepts\/|^theme\.ts$/.test(f))
      .filter((f) => /import \{[^}]*\btheme\b[^}]*\} from '[./]+theme\.ts'|dataset\.theme|data-theme/.test(readFileSync(src + f, 'utf8')))
    expect(readers.sort()).toEqual(READS_THEME)
  })
  it('theme variables are all colours, apart from one opacity', () => {
    const values = [...themeCss().matchAll(/(--[\w-]+):\s*([^;]+);/g)]
    expect(values.length).toBeGreaterThan(50)
    expect(values.filter(([, name, v]) => name !== '--dn-table-empty-ink' && !/^(#[0-9a-f]{3,8}|rgba?\(.+\)|color-mix\(.+\)|transparent|var\(--dn-[\w-]+\))$/i.test(v!.trim())).map((m) => m[0])).toEqual([])
  })
})
