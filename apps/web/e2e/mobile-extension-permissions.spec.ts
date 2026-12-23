import { expect, test } from '@playwright/test'
import { inside, walk } from './extension-permission-checks.ts'
import { fakePush, pushService } from './push-checks.ts'

// Phones have no right-click: "Notify me" is under More for a selected card.

for (const mode of ['dark', 'light']) test(`choose Notify me with a thumb, and get the notification${mode === 'light' ? ' (light screenshots)' : ''}`, async ({ page }, info) => {
  test.skip(mode === 'light' && !process.env.QA_SHOTS, 'Only when taking PR screenshots')
  await page.addInitScript((mode) => { try { localStorage.setItem('doggynote.theme', mode) } catch { /* the frame */ } }, mode)
  const service = await pushService()
  try {
    await fakePush(page, service.subscription)
    const card = page.getByTestId('extension-card')
    const at = { position: { x: 160, y: 20 } }
    await walk(page, service, {
      ...(process.env.QA_SHOTS && info.project.name === 'mobile-webkit' && { shot: async (name: string) => { await page.screenshot({ path: `../../docs/qa/extension-permissions/phone-${mode}-${name}.png` }) } }),
      press: (id) => page.getByTestId(id).tap(),
      menu: async () => {
        await card.tap(at)
        await page.getByTestId('selection-more').tap()
        await page.getByTestId('notify-me').scrollIntoViewIfNeeded()
        expect((await page.getByTestId('notify-me').boundingBox())!.height).toBeGreaterThanOrEqual(44)
      },
      use: async () => { await card.tap(at); await card.tap(at); await expect(inside(page).getByRole('button', { name: 'Remind' })).toBeEnabled() },
    })
  } finally { service.close() }
})
