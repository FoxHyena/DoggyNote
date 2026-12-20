import { expect, test } from '@playwright/test'
import { camera, freshBoard } from './helpers.ts'
import { center, pinch, seedCards, tap, tapEmpty, touchDrag } from './touch.ts'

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
