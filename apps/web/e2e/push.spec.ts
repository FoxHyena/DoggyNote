import { expect, test, type Page } from '@playwright/test'
import { avatarUser } from './avatar-checks.ts'
import { postSync } from './helpers.ts'
import { fakePush, pushFlow, pushService } from './push-checks.ts'

const press = (page: Page) => (id: string) => page.getByTestId(id).click()

test('turn notifications on, get a test one, stay on after a reload, turn them off', async ({ page }) => {
  const service = await pushService()
  try {
    await fakePush(page, service.subscription)
    await avatarUser(page)
    await pushFlow(page, service, press(page))
    await page.reload()
    await page.getByTestId('account').click()
    await expect(page.getByTestId('push-toggle')).toHaveAttribute('aria-checked', 'true')
    await page.getByTestId('push-toggle').click()
    await expect(page.getByTestId('push-toggle')).toHaveAttribute('aria-checked', 'false')
    await page.request.post('/api/push/test', { data: {} })
    await page.waitForTimeout(8000)
    expect(service.received).toHaveLength(1)
  } finally { service.close() }
})

test('someone else signing in on this browser doesn’t inherit them', async ({ page }) => {
  const service = await pushService()
  try {
    await fakePush(page, service.subscription)
    const second = { username: `second-${crypto.randomUUID().slice(0, 8)}`, password: 'phototest123' }
    expect((await page.request.post('/api/users', { data: second })).ok()).toBe(true)
    await avatarUser(page)
    await page.getByTestId('account').click()
    await page.getByTestId('push-toggle').click()
    await expect(page.getByTestId('push-toggle')).toHaveAttribute('aria-checked', 'true')
    await page.getByTestId('sign-out').click()
    await expect(page.getByTestId('canvas')).toHaveCount(0)
    expect((await page.request.post('/api/auth/login', { data: second })).ok()).toBe(true)
    await page.reload()
    await page.getByTestId('account').click()
    await expect(page.getByTestId('push-toggle')).toHaveAttribute('aria-checked', 'false')
  } finally { service.close() }
})

test('signing back in without a reload keeps this device’s notifications', async ({ page, request }) => {
  const service = await pushService()
  try {
    await fakePush(page, service.subscription)
    const me = await avatarUser(page)
    await page.getByTestId('account').click()
    await page.getByTestId('push-toggle').click()
    await expect(page.getByTestId('push-toggle')).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('Escape')
    // An admin (or a password change elsewhere) ends the session; the next sync asks to sign in again.
    expect((await request.delete(`/api/users/${me.id}/sessions`)).ok()).toBe(true)
    await page.evaluate(() => { dispatchEvent(new Event('online')); dispatchEvent(new Event('focus')) })
    const form = page.getByTestId('login-form')
    await expect(form).toBeVisible({ timeout: 20_000 })
    const registered = page.waitForResponse((r) => r.url().endsWith('/api/push/device') && r.ok())
    await form.locator('[name=username]').fill(me.username)
    await form.locator('[name=password]').fill('phototest123')
    await form.locator('button[type=submit]').click()
    await registered
    await page.request.post('/api/push/test', { data: {} })
    await expect.poll(() => service.received.length, { timeout: 20_000 }).toBe(1)
  } finally { service.close() }
})

test('the switch says Off when this device could not be registered, and works again after', async ({ page }) => {
  const service = await pushService()
  try {
    await fakePush(page, service.subscription)
    await avatarUser(page)
    await page.getByTestId('account').click()
    await page.getByTestId('push-toggle').click()
    await expect(page.getByTestId('push-toggle')).toHaveAttribute('aria-checked', 'true')
    await page.route('**/api/push/device', (route) => route.fulfill({ status: 500, json: { error: 'Down' } }))
    const failed = page.waitForResponse('**/api/push/device')
    await page.reload()
    await failed
    await page.getByTestId('account').click()
    await expect(page.getByTestId('push-toggle')).toHaveAttribute('aria-checked', 'false')
    await page.unroute('**/api/push/device')
    await page.getByTestId('push-toggle').click()
    await expect(page.getByTestId('push-toggle')).toHaveAttribute('aria-checked', 'true')
  } finally { service.close() }
})

test('blocked notifications say how to fix it', async ({ page }) => {
  await fakePush(page, {}, 'denied')
  await avatarUser(page)
  await page.getByTestId('account').click()
  await page.getByTestId('push-toggle').click()
  await expect(page.getByText('Notifications are blocked.')).toBeVisible()
  await expect(page.getByTestId('push-toggle')).toHaveAttribute('aria-checked', 'false')
})

test('nothing is offered until the server is set up for it', async ({ page }) => {
  await fakePush(page, {})
  await page.route('**/api/push/key', (route) => route.fulfill({ json: { key: null } }))
  const asked = page.waitForResponse('**/api/push/key')
  await avatarUser(page)
  await asked
  await page.getByTestId('account').click()
  await expect(page.getByTestId('sign-out')).toBeVisible()
  await expect(page.getByTestId('push-toggle')).toHaveCount(0)
})

// The real service worker. Only Chromium lets a test deliver a push to it, and its headless
// build never shows notifications, so this records what the worker asks for.
test('a push asks for the right notification, and clicking it opens its board', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium')
  await avatarUser(page)
  const cdp = await context.newCDPSession(page)
  const registered = new Promise<string>((done) => cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => { if (registrations[0]) done(registrations[0].registrationId) }))
  await cdp.send('ServiceWorker.enable')
  const started = context.waitForEvent('serviceworker')
  await page.evaluate(() => navigator.serviceWorker.register('/push-sw.js').then(() => navigator.serviceWorker.ready).then(() => undefined))
  const worker = await started
  await worker.evaluate(() => {
    const scope = self as unknown as { shown: unknown[]; registration: ServiceWorkerRegistration }
    scope.shown = []
    scope.registration.showNotification = async (title, options) => { scope.shown.push({ title, ...options }) }
  })
  const board = `board-${crypto.randomUUID()}`
  await postSync(page.request, { data: { changes: [{ id: board, patch: { kind: 'board', title: 'Walks', parentId: null, icon: 'paw', color: 'none', createdAt: 1 } }] } })
  await page.reload()
  await expect(page.getByTestId('canvas')).toBeVisible()
  await cdp.send('ServiceWorker.deliverPushMessage', { origin: new URL(page.url()).origin, registrationId: await registered, data: JSON.stringify({ tag: 'walk', title: 'Walk', body: 'Time to go', board }) })
  await expect.poll(() => worker.evaluate(() => (self as unknown as { shown: unknown[] }).shown)).toEqual([{ title: 'Walk', body: 'Time to go', tag: 'walk', icon: '/icons/icon-192.png', data: { board } }])
  await worker.evaluate((board) => {
    const event = Object.assign(new Event('notificationclick'), { notification: { data: { board }, close() {} }, waitUntil(work: Promise<unknown>) { void work.catch(() => {}) } })
    self.dispatchEvent(event)
  }, board)
  await expect(page.getByTestId('board-name')).toHaveText('Walks')
})
