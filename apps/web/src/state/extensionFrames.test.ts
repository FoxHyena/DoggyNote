import { expect, it } from 'vitest'
import { saveBudget } from './extensionFrames.ts'

it('lets quick use through, then slows a page that saves in a loop', () => {
  const budget = saveBudget()
  let now = 1000, saved = 0
  const run = (ms: number) => { const end = now + ms; saved = 0; while (now < end) { now += budget.wait(now); if (now >= end) break; budget.spend(now); saved++ } }
  expect(budget.wait(now)).toBe(0)
  run(6000)
  expect(saved).toBeGreaterThanOrEqual(29)
  run(60_000)
  expect(saved).toBeLessThanOrEqual(35)
  now += 60_000
  expect(budget.wait(now)).toBe(0)
})
