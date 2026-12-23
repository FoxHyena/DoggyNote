import { expect, test } from '@playwright/test'
import { clickEmpty, freshBoard } from './helpers.ts'
import { cardFor, inside, newId, publish, walk } from './extension-permission-checks.ts'
import { fakePush, pushService } from './push-checks.ts'

// What an extension may do once an admin allows it: know who's using it, and notify the people who
// chose that. Who is refused, and what's checked as one is sent: extensionNotify.integration.test.ts.

test('an admin allows it, someone chooses Notify me, and it reaches their device', async ({ page }) => {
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

test('a version that asks for something new runs without it until an admin allows it', async ({ page }) => {
  const id = newId()
  await freshBoard(page)
  await publish(page, id, [])
  expect((await page.request.post(`/api/extensions/${id}/on`, { data: { allow: [] } })).ok()).toBe(true)
  expect(await publish(page, id, ['name', 'notify'])).toMatchObject({ version: 2, waiting: ['name', 'notify'] })
  await page.reload()
  await cardFor(page, id)
  await expect(inside(page).getByText('Hello whoever you are')).toBeVisible()
  // It's told no, and nobody is offered notifications.
  await page.getByTestId('extension-card').dblclick({ position: { x: 200, y: 20 } })
  await inside(page).getByRole('button', { name: 'Remind' }).click()
  await expect(inside(page).getByText('Not set')).toBeVisible()
  await expect(page.getByTestId('extension-problem')).toContainText('an admin has to allow it')
  await clickEmpty(page)
  await page.getByTestId('extension-card').click({ button: 'right', position: { x: 200, y: 20 } })
  await expect(page.getByTestId('canvas-context-menu')).toBeVisible()
  await expect(page.getByTestId('notify-me')).toHaveCount(0)
  await page.keyboard.press('Escape')

  await page.getByTestId('account').click()
  await page.getByTestId('manage-extensions').click()
  const row = page.getByTestId(`extension-${id}`)
  await expect(row).toContainText('It runs without this until you allow it.')
  await row.getByRole('button', { name: 'Allow' }).click()
  await expect(row.getByRole('button', { name: 'Allow' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(inside(page).getByText('Hello rex')).toBeVisible()
})

// Screenshots for the pull request: QA_SHOTS=1 pnpm exec playwright test extension-permissions
for (const mode of ['Light', 'Dark'] as const) test(`screenshots, ${mode}`, async ({ page }, info) => {
  test.skip(!process.env.QA_SHOTS || info.project.name !== 'chromium', 'Only when taking PR screenshots')
  await page.addInitScript((mode) => { try { localStorage.setItem('doggynote.theme', mode) } catch { /* the frame */ } }, mode.toLowerCase())
  const service = await pushService()
  try {
    await fakePush(page, service.subscription)
    const card = page.getByTestId('extension-card'), at = { position: { x: 200, y: 20 } }
    await walk(page, service, { press: (id) => page.getByTestId(id).click(), menu: () => card.click({ button: 'right', ...at }), use: () => card.dblclick(at), shot: async (name) => { await page.screenshot({ path: `../../docs/qa/extension-permissions/desktop-${mode.toLowerCase()}-${name}.png` }) } })
  } finally { service.close() }
})
