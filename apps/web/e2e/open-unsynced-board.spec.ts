import { expect, test } from '@playwright/test'
import { freshBoard, postSync } from './helpers.ts'

test('a board made elsewhere a moment ago opens without waiting for the next sync', async ({ page }) => {
  await freshBoard(page)
  // Let the first syncs finish, so only opening the board can fetch it. The poll is every 10 seconds.
  await page.waitForTimeout(1500)
  const id = `board-${crypto.randomUUID()}`
  await postSync(page.request, { data: { changes: [{ id, patch: { kind: 'board', title: 'Just made', parentId: null, icon: 'paw', color: 'none', createdAt: 1 } }] } })
  let release = () => {}
  const held = new Promise<void>((done) => { release = done })
  await page.route('**/api/sync?**', async (route) => { await held; await route.continue() })
  await page.evaluate((id) => { location.hash = `#/b/${id}` }, id)
  await expect(page.locator('.gone')).toHaveText('Fetching…')
  release()
  await expect(page.getByTestId('canvas')).toBeVisible({ timeout: 3000 })
  await expect(page.getByText('This board is unavailable')).toHaveCount(0)
})

test('a board that does not exist still says so', async ({ page }) => {
  await freshBoard(page)
  await page.evaluate(() => { location.hash = '#/b/board-nobody-made-this' })
  await expect(page.getByRole('heading', { name: 'This board is unavailable' })).toBeVisible()
})
