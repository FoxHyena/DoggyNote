import { expect, test } from '@playwright/test'
import { freshBoard } from './helpers.ts'
import { seedCards, tap } from './touch.ts'

test('an extension’s error can be read and hidden by touch', async ({ page }) => {
  await freshBoard(page)
  const id = `kit-${crypto.randomUUID().slice(0, 8)}`
  const { token } = await (await page.request.post('/api/extension-key', { data: {} })).json() as { token: string }
  expect((await page.request.post(`/api/extensions/${id}/versions`, { headers: { authorization: `Bearer ${token}` }, data: { name: id, code: 'missing()' } })).status()).toBe(201)
  expect((await page.request.post(`/api/extensions/${id}/on`, { data: {} })).ok()).toBe(true)
  await page.reload()
  await seedCards(page, [{ type: 'extension', x: 10, y: 40, w: 300, content: { extension: id, height: 200 } }] as never)
  const problem = page.getByTestId('extension-problem'), hide = problem.getByRole('button', { name: 'Hide this error' })
  await expect(problem).toContainText('missing')
  const box = (await hide.boundingBox())!
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(43)
  await tap(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 })
  await expect(problem).toHaveCount(0)
})
