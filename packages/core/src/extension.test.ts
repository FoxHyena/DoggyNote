import { expect, it } from 'vitest'
import { EXTENSION_CAPS, extensionData, extensionTooBig, isExtensionField } from './extension.ts'

it('reads back only the values an extension saved', () => {
  expect(extensionData({ id: 'c', content: {}, ext_count: 2, ext_gone: null, extSummary: 'two', ext_a_b: { c: 1 } })).toEqual({ count: 2, a_b: { c: 1 } })
})
it('accepts plain names only', () => {
  for (const k of ['ext_a', 'ext_a_1', 'extSummary']) expect(isExtensionField(k)).toBe(true)
  for (const k of ['ext_', 'ext_a.b', "ext_a'", 'ext_a b', 'external', `ext_${'a'.repeat(41)}`]) expect(isExtensionField(k)).toBe(false)
})
it('limits how many values there are and how large', () => {
  const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`ext_v${i}`, 1]))
  expect(extensionTooBig(many(EXTENSION_CAPS.values), EXTENSION_CAPS)).toBe(false)
  expect(extensionTooBig(many(EXTENSION_CAPS.values + 1), EXTENSION_CAPS)).toBe(true)
  expect(extensionTooBig({ ext_text: 'x'.repeat(EXTENSION_CAPS.bytes) }, EXTENSION_CAPS)).toBe(true)
})
