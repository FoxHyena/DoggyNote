import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { themeCss } from '@doggynote/theme'
import { describe, expect, it } from 'vitest'

// The layout e2e tests run in one theme. That is enough only while the theme can't move anything, which this keeps true:
// a theme sets colours, and rules for one theme change only how things are painted.
const PAINT = new Set(['background', 'background-color', 'border-color', 'box-shadow', 'color', 'fill', 'filter', 'opacity', 'outline-color', 'stroke', 'text-shadow'])
// The guides show one of two screenshots; guides.spec.ts opens them in both themes.
const ALLOWED = new Set(['docs/docs.css: display'])
// Every ink card, in either theme, lets clicks through; the light selector is listed only to win over the light card shadow.
const SHARED = new Set(['cards/sketch.css: pointer-events'])

const src = fileURLToPath(new URL('.', import.meta.url))
const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.css'))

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
    expect(themed(css).filter((p) => !PAINT.has(p)).map((p) => `${file}: ${p}`).filter((p) => !ALLOWED.has(p) && !SHARED.has(p))).toEqual([])
  })
  it('theme variables are all colours, apart from one opacity', () => {
    const values = [...themeCss().matchAll(/(--[\w-]+):\s*([^;]+);/g)]
    expect(values.length).toBeGreaterThan(50)
    expect(values.filter(([, name, v]) => name !== '--dn-table-empty-ink' && !/^(#[0-9a-f]{3,8}|rgba?\(.+\)|color-mix\(.+\)|transparent|var\(--dn-[\w-]+\))$/i.test(v!.trim())).map((m) => m[0])).toEqual([])
  })
})
