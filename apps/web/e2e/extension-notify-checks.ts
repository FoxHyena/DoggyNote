import { expect, type Page } from '@playwright/test'
import { freshBoard, waitForSync } from './helpers.ts'
import { pushService } from './push-checks.ts'
import { seedCards } from './touch.ts'

/** Greets whoever is using it, and asks for a notification a moment from now. */
const CODE = `
const who = document.createElement('p'), bell = document.createElement('p'), set = document.createElement('button'), stop = document.createElement('button'), said = document.createElement('p')
set.textContent = 'Remind'; stop.textContent = 'Cancel'
set.style.minHeight = stop.style.minHeight = '44px'
set.onclick = async () => { said.textContent = await dn.notify('walk', dn.now() + 3000.5, 'Time for a walk') ? 'Reminder set' : 'Not set' }
stop.onclick = async () => { said.textContent = await dn.notify('walk', null) ? 'Cancelled' : 'Not cancelled' }
dn.on = () => { who.textContent = 'Hello ' + dn.me?.name; bell.textContent = dn.notifying ? 'You’ll be told' : 'You won’t be told' }
document.getElementById('app').append(who, bell, set, ' ', stop, said)`

export const inside = (page: Page) => page.frameLocator('[data-testid=extension-frame]')
export async function publish(page: Page, id: string, code = CODE) {
  const { token } = await (await page.request.post('/api/extension-key', { data: {} })).json() as { token: string }
  const res = await page.request.post(`/api/extensions/${id}/versions`, { headers: { authorization: `Bearer ${token}` }, data: { name: 'Walkies', height: 200, code } })
  expect(res.status()).toBe(201)
}
export const newId = () => `walkies-${crypto.randomUUID().slice(0, 8)}`
export async function cardFor(page: Page, id: string) {
  await seedCards(page, [{ type: 'extension', x: 40, y: 40, w: 320, content: { extension: id, height: 200 } }] as never)
  await waitForSync(page)
  await expect(inside(page).getByRole('button', { name: 'Remind' })).toBeVisible()
}

/** Approve it, choose to be told, and get the notification. `press` clicks or taps. */
export async function walk(page: Page, service: Awaited<ReturnType<typeof pushService>>, by: { press: (testid: string) => Promise<void>; menu: () => Promise<void>; use: () => Promise<void>; shot?: (name: string) => Promise<void> }) {
  const id = newId()
  await freshBoard(page)
  await publish(page, id)
  await by.press('account')
  await by.press('manage-extensions')
  const row = page.getByTestId(`extension-${id}`)
  await expect(page.getByTestId('extensions')).toContainText('An approved extension can see the name of whoever is using it, and notify people who choose “Notify me” on its card.')
  await expect(row).toContainText('Waiting for your approval')
  // Once it has slid in.
  if (by.shot) await page.getByTestId('extensions').evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)))
  await by.shot?.('approve')
  await row.getByRole('button', { name: 'Approve' }).click()
  await expect(row).toContainText('Version 1 is live')
  await page.keyboard.press('Escape')
  await cardFor(page, id)
  await expect(inside(page).getByText('Hello rex')).toBeVisible()
  await expect(inside(page).getByText('You won’t be told')).toBeVisible()

  await by.menu()
  await expect(page.getByTestId('notify-me')).toHaveText('Notify me')
  await by.shot?.('menu')
  await by.press('notify-me')
  await expect(page.getByText('This card will notify you.')).toBeVisible()
  await expect(inside(page).getByText('You’ll be told')).toBeVisible()

  await by.use()
  await inside(page).getByRole('button', { name: 'Remind' }).click()
  await expect(inside(page).getByText('Reminder set')).toBeVisible()
  await expect.poll(() => service.received.length, { timeout: 20_000 }).toBe(1)
  const { key } = await (await page.request.get('/api/push/key')).json() as { key: string }
  const board = new URL(page.url()).hash.split('/').pop()
  expect(service.read(service.received[0]!, key)).toMatchObject({ title: 'Walkies', body: 'Time for a walk', board })
  return id
}
