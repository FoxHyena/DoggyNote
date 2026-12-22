import { expect, test } from '@playwright/test'
import { camera, freshBoard } from './helpers.ts'
import { center, fakeKeyboard, pinch, seedCards, tap, tapEmpty, touchDrag } from './touch.ts'

// Prototype: a sandboxed page inside a card, on phones (docs/extensions-prototype.md).

test('a finger pans over the card, a double tap uses it, and tapping the board leaves', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('doggynote.proto.extensions', '1'))
  await freshBoard(page)
  await seedCards(page, [{ type: 'extension', x: 0, y: 40, w: 280, content: { extension: 'counter' } }])
  const el = page.getByTestId('extension-frame'), frame = page.frameLocator('[data-testid=extension-frame]')
  await expect(el).toHaveAttribute('data-ready', '')
  const start = await camera(page), c = await center(el)
  await touchDrag(page, c, { x: c.x, y: c.y + 120 })
  await expect.poll(async () => JSON.stringify(await camera(page))).not.toBe(JSON.stringify(start))
  await pinch(page, await center(el), 1.3)
  await expect.poll(async () => (await camera(page)).zoom).toBeGreaterThan(1.1)
  await page.waitForTimeout(600)
  const p = await center(el)
  await tap(page, p)
  await tap(page, p)
  await expect(el).not.toHaveAttribute('inert', '')
  await frame.getByRole('button', { name: 'Add one' }).tap()
  await expect(frame.locator('#n')).toHaveText('1')
  await tapEmpty(page)
  await expect(el).toHaveAttribute('inert', '')
  await expect(frame.locator('#n')).toHaveText('1')
})

test('a field low on the screen moves above the keyboard', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('doggynote.proto.extensions', '1'))
  await freshBoard(page)
  // The note sets where the board opens, so the extension starts near the bottom of the screen.
  await seedCards(page, [
    { type: 'note', x: 0, y: 0, w: 280, content: { md: 'top' } },
    { type: 'extension', x: 0, y: 360, w: 280, content: { extension: 'counter' } },
  ])
  const el = page.getByTestId('extension-frame'), name = page.frameLocator('[data-testid=extension-frame]').getByLabel('Name')
  await expect(el).toHaveAttribute('data-ready', '')
  // Near its top: a short phone's bottom bar covers the middle.
  const box = (await el.boundingBox())!, p = { x: box.x + box.width / 2, y: box.y + 10 }
  await tap(page, p)
  await tap(page, p)
  await expect(el).not.toHaveAttribute('inert', '')
  await name.tap()
  await expect(name).toBeFocused()
  const hidden = await page.evaluate(() => innerHeight * 0.55)
  expect((await name.boundingBox())!.y).toBeGreaterThan(hidden)
  await fakeKeyboard(page, true)
  await expect.poll(async () => { const b = (await name.boundingBox())!; return b.y + b.height }).toBeLessThan(hidden)
  expect((await name.boundingBox())!.y).toBeGreaterThan(0)
  await name.pressSequentially('Biscuit')
  await fakeKeyboard(page, false)
  // Putting the keyboard away isn't the end: the rest of the page may still be wanted.
  await expect(el).not.toHaveAttribute('inert', '')
  await expect(name).toHaveValue('Biscuit')
})
