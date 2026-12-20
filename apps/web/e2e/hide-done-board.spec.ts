import { expect, test, type Page } from '@playwright/test'
import { MOD, freshBoard, waitForSync } from './helpers.ts'
import { seedCards } from './touch.ts'

// One switch in the board menu folds done tasks away in every to-do list on the board.

const item = (text: string, done = false) => ({ id: text.toLowerCase(), text, done, ...(done && { doneAt: Date.now() }) })
const todo = (title: string, x: number, items: ReturnType<typeof item>[], extra = {}) => ({ type: 'todo', x, w: 240, content: { title, items, ...extra } })
const list = (page: Page, title: string) => page.locator('[data-type=todo]', { hasText: title })
const rows = (page: Page, title: string) => list(page, title).locator('.todo-item .todo-text').evaluateAll((els) => els.map((e) => e.firstChild?.textContent ?? ''))

async function toggle(page: Page, on: boolean) {
  await page.getByTestId('board-more').click()
  const row = page.getByTestId('board-hide-done')
  await expect(row).toHaveAttribute('aria-checked', String(!on))
  await row.click()
  await expect(page.getByTestId('board-actions-menu')).toHaveCount(0)
}

test.beforeEach(async ({ page }) => {
  await freshBoard(page)
})

test('folds done tasks in every list, survives a reload, and undoes in one step', async ({ page }) => {
  await seedCards(page, [
    todo('Chores', 0, [item('Vacuum'), item('Dishes', true)]),
    todo('Shopping', 280, [item('Kibble'), item('Bowl', true), item('Leash', true)]),
  ])
  const tall = (await list(page, 'Shopping').boundingBox())!.height
  await toggle(page, true)
  await expect.poll(() => rows(page, 'Chores')).toEqual(['Vacuum'])
  await expect.poll(() => rows(page, 'Shopping')).toEqual(['Kibble'])
  await expect(list(page, 'Shopping').getByTestId('todo-done-toggle')).toHaveText('2 done')
  expect((await list(page, 'Shopping').boundingBox())!.height).toBeLessThan(tall)

  await waitForSync(page)
  await page.reload()
  await expect.poll(() => rows(page, 'Shopping')).toEqual(['Kibble'])

  // Undo history starts afresh on reload: switch off, undo (on again), then off for good.
  await toggle(page, false)
  await expect.poll(() => rows(page, 'Shopping')).toEqual(['Kibble', 'Bowl', 'Leash'])
  await page.keyboard.press(`${MOD}+z`)
  await expect.poll(() => rows(page, 'Shopping')).toEqual(['Kibble'])
  await expect.poll(() => rows(page, 'Chores')).toEqual(['Vacuum'])
})

test('a ticked task folds after a beat, one list can be opened, and its own option is kept', async ({ page }) => {
  await seedCards(page, [
    todo('Chores', 0, [item('Vacuum'), item('Dishes', true)]),
    todo('Shopping', 280, [item('Kibble'), item('Bowl', true)], { hideDone: true }),
  ])
  await toggle(page, true)
  await list(page, 'Chores').getByRole('checkbox', { name: 'Vacuum' }).check()
  expect(await rows(page, 'Chores')).toEqual(['Vacuum'])
  await expect.poll(() => rows(page, 'Chores')).toEqual([])
  await expect(list(page, 'Chores').getByTestId('todo-done-toggle')).toHaveText('2 done')
  await list(page, 'Chores').getByTestId('todo-done-toggle').click()
  await expect.poll(() => rows(page, 'Chores')).toEqual(['Vacuum', 'Dishes'])

  // The list's own option shows why it is folded and can't contradict the board.
  await list(page, 'Chores').locator('.todo-title').click()
  await page.getByTestId('todo-options').click()
  await expect(page.getByTestId('todo-hide-done')).toBeDisabled()
  await expect(page.getByTestId('todo-hide-done')).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')

  await toggle(page, false)
  await expect(list(page, 'Chores').getByTestId('todo-done-toggle')).toHaveCount(0)
  await expect.poll(() => rows(page, 'Shopping')).toEqual(['Kibble'])

  // Switching on again folds the list that was left open.
  await toggle(page, true)
  await expect.poll(() => rows(page, 'Chores')).toEqual([])
})

test('switching while typing in a list keeps the text and folds at once', async ({ page }) => {
  await seedCards(page, [todo('Chores', 0, [item('Vacuum'), item('Dishes', true)])])
  await list(page, 'Chores').locator('.todo-text', { hasText: 'Vacuum' }).dblclick()
  const input = page.getByTestId('todo-item-input').first()
  await input.focus()
  await page.keyboard.press('End')
  await page.keyboard.type(' stairs')
  await toggle(page, true)
  await expect(page.getByTestId('todo-item-input')).toHaveCount(0)
  await expect.poll(() => rows(page, 'Chores')).toEqual(['Vacuum stairs'])
  await page.keyboard.press(`${MOD}+z`)
  await expect.poll(() => rows(page, 'Chores')).toEqual(['Vacuum stairs', 'Dishes'])
})

test('is offered only when a list has something done, and works from the keyboard', async ({ page }) => {
  await seedCards(page, [todo('Chores', 0, [item('Vacuum'), item('Dishes')])])
  await page.getByTestId('board-more').click()
  await expect(page.getByTestId('board-actions-menu')).toBeVisible()
  await expect(page.getByTestId('board-hide-done')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await list(page, 'Chores').getByRole('checkbox', { name: 'Dishes' }).check()
  await page.getByTestId('board-more').click()
  await expect(page.getByTestId('board-hide-done')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => rows(page, 'Chores')).toEqual(['Vacuum'])
})

test('people with a view link see the lists folded too, and can open one', async ({ page, browser }) => {
  await seedCards(page, [todo('Chores', 0, [item('Vacuum'), item('Dishes', true)])])
  await toggle(page, true)
  await waitForSync(page)
  await page.getByTestId('share').click()
  await page.getByTestId('create-share').click()
  const url = await page.getByTestId('share-url').first().inputValue()
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  try {
    const viewer = await context.newPage()
    await viewer.goto(url)
    await expect.poll(() => rows(viewer, 'Chores')).toEqual(['Vacuum'])
    await viewer.getByTestId('todo-done-toggle').click()
    await expect.poll(() => rows(viewer, 'Chores')).toEqual(['Vacuum', 'Dishes'])
  } finally { await context.close() }
})
