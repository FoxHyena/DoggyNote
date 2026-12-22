import { expect, test, type Page } from '@playwright/test'
import { at, camera, freshBoard } from './helpers.ts'
import { note, seedCards } from './touch.ts'

// What keeps a big board fast (CLAUDE.md, rule 3), checked by what is on the page rather than by the clock, so it
// can fail a pull request. perf.spec.ts measures the actual speed. canvas.spec.ts covers the overview below 35%.

const COLUMNS = 15, CARDS = 180

test.beforeEach(async ({ page }) => {
  await freshBoard(page)
  await seedCards(page, Array.from({ length: CARDS }, (_, i) => note(`Card ${i}`, (i % COLUMNS) * 300, Math.floor(i / COLUMNS) * 160)))
})

const cards = (page: Page) => page.getByTestId('card')
const one = (page: Page, i: number) => cards(page).filter({ hasText: new RegExp(`^Card ${i}$`) })

test('cards off the screen are not mounted, and appear when the board is moved to them', async ({ page }) => {
  await expect(one(page, 0)).toBeVisible()
  const last = one(page, CARDS - 1)
  await expect(last).toHaveCount(0)
  expect(await cards(page).count()).toBeLessThan(CARDS / 2)
  const p = await at(page, 0.5, 0.5)
  await page.mouse.move(p.x, p.y)
  await page.mouse.wheel((COLUMNS - 2) * 300, (CARDS / COLUMNS - 2) * 160)
  await expect(last).toBeVisible()
  await expect(one(page, 0)).toHaveCount(0)
  expect(await cards(page).count()).toBeLessThan(CARDS / 2)
})

test('moving and zooming the board changes the world’s transform and nothing on the cards', async ({ page }) => {
  await expect(one(page, 0)).toBeVisible()
  // Nothing inside a card may ask for a layer of its own either.
  expect(await cards(page).evaluateAll((els) => els.flatMap((el) => [el, ...el.querySelectorAll('*')]).filter((el) => { const s = getComputedStyle(el); return s.willChange !== 'auto' || s.transform.startsWith('matrix3d') }).length)).toBe(0)
  const placed = await cards(page).evaluateAll((els) => els.map((el) => {
    const s = getComputedStyle(el)
    return { transform: s.transform, translate: s.translate, scale: s.scale, position: s.position, left: s.left }
  }))
  // Placed with left and top. A transform on each card made the browser rebuild every layer on every frame.
  for (const s of placed) expect(s).toMatchObject({ transform: 'none', translate: 'none', scale: 'none', position: 'absolute' })
  expect(new Set(placed.map((s) => s.left)).size).toBeGreaterThan(2)

  await page.getByTestId('world').evaluate((world) => {
    const touched: string[] = ((window as unknown as { touched: string[] }).touched = [])
    new MutationObserver((list) => {
      for (const m of list) if (m.target !== world) touched.push(`${m.attributeName} on ${(m.target as Element).closest('[data-testid]')?.getAttribute('data-testid')}`)
    }).observe(world, { attributes: true, subtree: true })
  })
  const before = await camera(page), p = await at(page, 0.5, 0.5)
  await page.mouse.move(p.x, p.y)
  await page.evaluate(() => { (window as unknown as { touched: string[] }).touched.length = 0 }) // The pointer lands on a card first.
  await page.mouse.wheel(30, 20)
  await page.mouse.wheel(20, 30)
  await expect.poll(async () => (await camera(page)).tx).toBeLessThan(before.tx - 40)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -20)
  await page.keyboard.up('Control')
  await expect.poll(async () => (await camera(page)).zoom).toBeGreaterThan(before.zoom)
  expect(await page.evaluate(() => (window as unknown as { touched: string[] }).touched)).toEqual([])
})

test('only the card being edited has an editor', async ({ page }) => {
  const editors = page.locator('.cm-editor, [contenteditable=true], .card textarea')
  await expect(one(page, 16)).toBeVisible()
  await expect(editors).toHaveCount(0)
  await one(page, 16).dblclick()
  await expect(page.getByTestId('note-editor')).toBeVisible()
  await expect(page.locator('.cm-editor')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(editors).toHaveCount(0)
})
