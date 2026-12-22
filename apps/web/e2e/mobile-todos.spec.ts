import { expect, test, type Page } from '@playwright/test'
import { freshBoard } from './helpers.ts'
import { fakeKeyboard, seedCards, tap, tapOn } from './touch.ts'
import { size } from './motion-helpers.ts'

// Phones: ticking chores with a thumb. Rows settle a beat after the last tap, so
// quick taps down a list never land on a row that just moved.

const list = (page: Page) => page.locator('[data-type=todo]').first()
const texts = (page: Page) => list(page).locator('.todo-item .todo-text').evaluateAll((els) => els.map((e) => e.firstChild?.textContent ?? ''))

async function tapGutter(page: Page, text: string) {
  let point!: { x: number; y: number }
  await expect.poll(async () => {
    const box = await list(page).getByRole('checkbox', { name: text }).boundingBox()
    if (!box) return false // A sync render can briefly replace the row.
    // A fingertip lands a little off the 14px box.
    point = { x: box.x + box.width / 2 + 10, y: box.y + box.height / 2 + 4 }
    return true
  }).toBe(true)
  await tap(page, point)
}

test.beforeEach(async ({ page }) => {
  await freshBoard(page)
  await seedCards(page, [{ type: 'todo', x: 0, y: 0, w: 280, content: { title: 'Chores', items: ['Vacuum', 'Dishes', 'Laundry', 'Bins'].map((t) => ({ id: t.toLowerCase(), text: t, done: false })) } }])
})

test('task details stay open as the text keyboard gives way to a date picker', async ({ page }) => {
  const card = list(page)
  await tapOn(page, card.locator('.todo-title'))
  await tapOn(page, card.getByText('Vacuum', { exact: true }))
  await expect(card.getByTestId('todo-item-input').first()).toBeVisible()
  await fakeKeyboard(page, true)
  await card.getByRole('button', { name: 'Task details for Vacuum' }).tap()
  const due = card.getByLabel('Due', { exact: true })
  await expect(due).toBeVisible()
  await fakeKeyboard(page, false)
  await expect(due).toBeVisible()
  await due.fill('2027-02-24')
  await page.keyboard.press('Escape')
  await expect(card.locator('[data-row-id="vacuum"]')).toContainText('2027')
})

test('quick taps down a list tick the rows under the finger, then they settle', async ({ page }) => {
  await tapGutter(page, 'Vacuum')
  await page.waitForTimeout(250)
  await tapGutter(page, 'Dishes')
  await page.waitForTimeout(250)
  await tapGutter(page, 'Laundry')
  // Nothing has moved yet: each tap restarted the wait.
  expect(await texts(page)).toEqual(['Vacuum', 'Dishes', 'Laundry', 'Bins'])
  await expect(list(page).getByRole('checkbox', { name: 'Laundry' })).toBeChecked()
  await expect.poll(() => texts(page)).toEqual(['Bins', 'Vacuum', 'Dishes', 'Laundry'])
  await expect(list(page).getByRole('checkbox', { name: 'Bins' })).not.toBeChecked()
  await expect(list(page).getByTestId('todo-done-at')).toHaveCount(3)
  await expect(page.getByTestId('todo-item-input')).toHaveCount(0)
})

test('a tap just after the rows swap is ignored, so it cannot hit the row that slid under the finger', async ({ page }) => {
  const dishes = (await list(page).getByRole('checkbox', { name: 'Dishes' }).boundingBox())!
  // The list ignores taps for a moment by the clock. Hold the clock still, so a busy machine can't use that moment up.
  const swap = Date.now()
  await page.clock.setFixedTime(swap)
  await tapGutter(page, 'Vacuum')
  await expect.poll(() => texts(page)).toEqual(['Dishes', 'Laundry', 'Bins', 'Vacuum'])
  await page.clock.setFixedTime(swap + 500)
  await tap(page, { x: dishes.x + dishes.width / 2 + 10, y: dishes.y + dishes.height / 2 + 4 })
  await expect(list(page).getByRole('checkbox', { name: 'Laundry' })).not.toBeChecked()
  await expect(list(page).getByRole('checkbox', { name: 'Vacuum' })).toBeChecked()
  // Once settled, taps count again.
  await page.clock.setFixedTime(swap + 700)
  await tapGutter(page, 'Dishes')
  await expect(list(page).getByRole('checkbox', { name: 'Dishes' })).toBeChecked()
})

test('list options open as a sheet from the selection bar', async ({ page }) => {
  await tapOn(page, list(page).locator('.todo-title'))
  await page.getByTestId('selection-more').tap()
  const menu = page.getByTestId('selection-more-menu')
  await expect(menu).toBeVisible()
  const box = (await menu.boundingBox())!
  const viewport = page.viewportSize()!
  expect(box.x).toBeLessThanOrEqual(1)
  expect(box.x + box.width).toBeGreaterThanOrEqual(viewport.width - 1)
  await page.getByTestId('todo-hide-done').tap()
  await expect(page.getByTestId('todo-hide-done')).toHaveAttribute('aria-checked', 'true')
})

test('the board sheet folds done tasks away in every list', async ({ page }) => {
  await tapGutter(page, 'Vacuum')
  await expect.poll(() => texts(page)).toEqual(['Dishes', 'Laundry', 'Bins', 'Vacuum'])
  await page.getByTestId('board-more').tap()
  const row = page.getByTestId('board-hide-done')
  await expect(row).toBeVisible()
  expect((await size(row)).height).toBeGreaterThanOrEqual(44)
  // tap() waits for the sheet to finish sliding up; a tap at measured coordinates can miss the row.
  await row.tap()
  await expect(page.getByTestId('board-actions-menu')).toHaveCount(0)
  await expect.poll(() => texts(page)).toEqual(['Dishes', 'Laundry', 'Bins'])
  await expect(page.getByTestId('todo-done-toggle')).toHaveText('1 done')
})
