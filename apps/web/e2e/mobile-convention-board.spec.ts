import { expect, test } from '@playwright/test'
import { freshBoard, setAccountAppearance } from './helpers.ts'
import { blur, seedConventions, tile } from './convention-fixture.ts'

// Phones: add a convention from the dock and tap its tile to open the convention's board.

test.beforeEach(async ({ page }) => {
  await freshBoard(page)
})

test('add a convention from the dock, then tap its tile open', async ({ page }) => {
  await page.getByTestId('dock-add').tap()
  await page.getByTestId('add-smart').tap()
  await page.getByRole('button', { name: 'Conventions', exact: true }).tap()
  await page.locator('#con-edition').fill('good dog')
  await page.getByRole('button', { name: /Good Dog 2027/ }).tap()
  const card = tile(page, 'Good Dog 2027')
  await expect(card.getByTestId('convention-dates')).toHaveText('2027-02-24 – 2027-02-28')
  await expect(card).toContainText('Pack Hall')
  // The details fit the tile's width on a phone too.
  const box = (await card.boundingBox())!, details = (await card.getByTestId('convention-details').boundingBox())!
  expect(details.x + details.width).toBeLessThanOrEqual(box.x + box.width + 1)
  // Refresh details is in the selection sheet's More menu.
  await page.getByTestId('selection-more').tap()
  await page.getByTestId('refresh-convention').tap()
  await expect(page.getByTestId('selection-more-menu')).toHaveCount(0)
  await expect(card.getByTestId('convention-checked')).toContainText('Checked')
  // A new tile is already selected, so one more tap opens its board.
  await card.locator('.board-tile').tap()
  await expect(page.getByTestId('board-name')).toHaveText('Good Dog 2027')
})

// Screenshots for the pull request: QA_SHOTS=1 pnpm exec playwright test mobile-convention-board
test('screenshots of convention tiles on a phone, light and dark', async ({ page }, testInfo) => {
  test.skip(!process.env.QA_SHOTS, 'Only when taking PR screenshots')
  await seedConventions(page, 'stack')
  for (const mode of ['Light', 'Dark'] as const) {
    await setAccountAppearance(page, mode, { tap: true })
    await blur(page)
    await page.screenshot({ path: `../../docs/qa/convention-board/${testInfo.project.name}-${mode.toLowerCase()}.png` })
  }
})
