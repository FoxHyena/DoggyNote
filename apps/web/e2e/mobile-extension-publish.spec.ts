import { expect, test } from '@playwright/test'
import { freshBoard } from './helpers.ts'

// Phones: approve an extension with a thumb, then add it from the dock.

test('approve an extension and add it from the dock', async ({ page }) => {
  const id = `phone-${crypto.randomUUID().slice(0, 8)}`
  await freshBoard(page)
  const { token } = await (await page.request.post('/api/extension-key', { data: {} })).json() as { token: string }
  const published = await page.request.post(`/api/extensions/${id}/versions`, { headers: { authorization: `Bearer ${token}` }, data: { name: `Phone ${id}`, code: "document.getElementById('app').append('Hello from a card')" } })
  expect(published.status()).toBe(201)

  await page.getByTestId('account').tap()
  await page.getByTestId('manage-extensions').tap()
  const dialog = page.getByTestId('extensions'), row = page.getByTestId(`extension-${id}`)
  const approve = row.getByRole('button', { name: 'Approve' })
  await approve.scrollIntoViewIfNeeded()
  expect((await approve.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  // Nothing runs off the side.
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  await approve.tap()
  await expect(row).toContainText('Version 1 is live')
  await dialog.getByRole('button', { name: 'Close' }).tap()

  await page.getByTestId('dock-add').tap()
  await page.getByTestId('add-smart').tap()
  await page.getByTestId(`add-extension-${id}`).tap()
  await expect(page.frameLocator('[data-testid=extension-frame]').getByText('Hello from a card')).toBeVisible()
})
