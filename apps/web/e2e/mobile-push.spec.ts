import { expect, test } from '@playwright/test'
import { avatarUser } from './avatar-checks.ts'
import { fakePush, pushFlow, pushService } from './push-checks.ts'
import { size } from './motion-helpers.ts'

test('turn on notifications from the account sheet and get a test one', async ({ page }) => {
  const service = await pushService()
  try {
    await fakePush(page, service.subscription)
    await avatarUser(page)
    await pushFlow(page, service, (id) => page.getByTestId(id).tap())
    expect((await size(page.getByTestId('push-toggle'))).height).toBeGreaterThanOrEqual(44)
    await expect(page.getByTestId('push-toggle')).toBeInViewport()
  } finally { service.close() }
})
