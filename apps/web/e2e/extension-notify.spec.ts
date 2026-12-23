import { expect, test } from '@playwright/test'
import { clickEmpty, freshBoard } from './helpers.ts'
import { cardFor, inside, newId, publish, walk } from './extension-notify-checks.ts'
import { fakePush, pushService } from './push-checks.ts'

// An approved extension knows who's using it, and can notify the people who chose that. Who is refused, and
// what's checked as one is sent: extensionNotify.integration.test.ts.

test('an admin approves it, someone chooses Notify me, and it reaches their device', async ({ page }) => {
  const service = await pushService()
  try {
    await fakePush(page, service.subscription)
    const card = page.getByTestId('extension-card')
    const menu = () => card.click({ button: 'right', position: { x: 200, y: 20 } })
    await walk(page, service, { press: (id) => page.getByTestId(id).click(), menu, use: () => card.dblclick({ position: { x: 200, y: 20 } }) })

    // Cancelling one, then not being told any more. (That nothing is then sent: the server test.)
    await inside(page).getByRole('button', { name: 'Remind' }).click()
    await expect(inside(page).getByText('Reminder set')).toBeVisible()
    await inside(page).getByRole('button', { name: 'Cancel' }).click()
    await expect(inside(page).getByText('Cancelled')).toBeVisible()
    await clickEmpty(page)
    await menu()
    await expect(page.getByTestId('notify-me')).toHaveText('Stop notifying me')
    await page.getByTestId('notify-me').click()
    await expect(inside(page).getByText('You won’t be told')).toBeVisible()
    await page.reload()
    await expect(inside(page).getByText('You won’t be told')).toBeVisible()
  } finally { service.close() }
})

test('Notify me shows only on cards that send notifications, or that you already chose', async ({ page }) => {
  const id = newId(), card = page.getByTestId('extension-card'), menu = () => card.click({ button: 'right', position: { x: 200, y: 20 } })
  const quiet = `const b = document.createElement('button'); b.textContent = 'Remind'; document.getElementById('app').append(b)`
  await freshBoard(page)
  await publish(page, id, quiet)
  expect((await page.request.post(`/api/extensions/${id}/on`, { data: {} })).ok()).toBe(true)
  await page.reload()
  await cardFor(page, id)
  await menu()
  await expect(page.getByTestId('canvas-context-menu')).toBeVisible()
  await expect(page.getByTestId('notify-me')).toHaveCount(0)
  await page.keyboard.press('Escape')

  await publish(page, id)
  await page.reload()
  await expect(inside(page).getByText('You won’t be told')).toBeVisible()
  await menu()
  await expect(page.getByTestId('notify-me')).toHaveText('Notify me')
  await page.keyboard.press('Escape')
  // Chosen, then a version that sends none: it can still be stopped.
  const saved = await page.evaluate(() => document.querySelector('[data-testid=extension-card]')!.closest('[data-card-id]')?.getAttribute('data-card-id'))
  expect((await page.request.post(`/api/extension-cards/${saved}/follow`, { data: { on: true } })).ok()).toBe(true)
  await publish(page, id, quiet + ' // again')
  await page.reload()
  await expect(inside(page).getByRole('button', { name: 'Remind' })).toBeVisible()
  await menu()
  await page.getByTestId('notify-me').click()
  await menu()
  await expect(page.getByTestId('canvas-context-menu')).toBeVisible()
  await expect(page.getByTestId('notify-me')).toHaveCount(0)
})

// Screenshots for the pull request: QA_SHOTS=1 pnpm exec playwright test extension-notify
for (const mode of ['Light', 'Dark'] as const) test(`screenshots, ${mode}`, async ({ page }, info) => {
  test.skip(!process.env.QA_SHOTS || info.project.name !== 'chromium', 'Only when taking PR screenshots')
  await page.addInitScript((mode) => { try { localStorage.setItem('doggynote.theme', mode) } catch { /* the frame */ } }, mode.toLowerCase())
  const service = await pushService()
  try {
    await fakePush(page, service.subscription)
    const card = page.getByTestId('extension-card'), at = { position: { x: 200, y: 20 } }
    await walk(page, service, { press: (id) => page.getByTestId(id).click(), menu: () => card.click({ button: 'right', ...at }), use: () => card.dblclick(at), shot: async (name) => { await page.screenshot({ path: `../../docs/qa/extension-notify/desktop-${mode.toLowerCase()}-${name}.png` }) } })
  } finally { service.close() }
})
