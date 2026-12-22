import { openParentBoard, shareLoaded } from './helpers.ts'
import { pullAllObjects } from './helpers.ts'
import { postSync } from './helpers.ts'
import { waitForSync } from './helpers.ts'
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { addNote, at, cardByText, chooseAppearance, dragBy, freshBoard } from './helpers.ts'
import { seedCards } from './touch.ts'
import { grid, tableFields } from './tables.ts'

// Extra devices are outside Playwright's context fixture; close them after
// every test so old pages cannot keep polling in later tests.
const viewerContexts = new Set<BrowserContext>()
test.afterEach(async () => {
  const contexts = [...viewerContexts]
  viewerContexts.clear()
  await Promise.all(contexts.map((context) => context.close()))
})


async function createShare(page: Page, includeChildren = true): Promise<string> {
  await page.getByTestId('share').click()
  const panel = page.getByTestId('share-panel')
  if (!includeChildren) await panel.getByTestId('include-children').uncheck()
  await shareLoaded(page)
  await panel.getByTestId('create-share').click()
  const url = await panel.getByTestId('share-url').first().inputValue()
  expect(url).toMatch(/\/s\/[A-Za-z0-9_-]{20,}$/)
  return url
}

/** A stranger: no cookies, no storage. */
async function stranger(browser: Browser, url: string): Promise<Page> {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  viewerContexts.add(ctx)
  const p = await ctx.newPage()
  await p.goto(url)
  return p
}

test('a share link opens logged-out, read-only, with inner boards reachable', async ({ page, browser, browserName }) => {
  const title = await freshBoard(page)
  await addNote(page, 'public bone', 0.4, 0.4)
  await page.getByTestId('tool-board').click()
  await page.keyboard.type('Inner sanctum')
  await page.keyboard.press('Enter')
  await cardByText(page, 'Inner sanctum').locator('.board-tile').dblclick()
  await addNote(page, 'secret-ish treat')
  await openParentBoard(page, 'last')
  const url = await createShare(page, true)

  const v = await stranger(browser, url)
  await expect(v.getByTestId('viewer')).toBeVisible()
  await expect(v.getByTestId('board-name')).toHaveText(title)
  await expect(cardByText(v, 'public bone')).toBeVisible()
  await expect(v.getByTestId('canvas-controls')).toBeVisible()
  await expect(v.getByTestId('snap-toggle')).toHaveCount(0)
  await expect(v.getByTestId('account')).toHaveCount(0)
  // Appearance is one icon in the viewer's top bar.
  await chooseAppearance(v, 'Light')
  await expect(v.locator('html')).toHaveAttribute('data-theme', 'light')
  // No editing affordances.
  await expect(v.locator('.toolbar')).toHaveCount(0)
  await expect(v.getByTestId('undo')).toHaveCount(0)
  await expect(v.getByTestId('connect-handle')).toHaveCount(0)
  const p = await at(v, 0.8, 0.8)
  await v.mouse.dblclick(p.x, p.y)
  await expect(v.getByTestId('note-editor')).toHaveCount(0)
  await cardByText(v, 'public bone').click()
  await v.keyboard.press('Backspace')
  await expect(cardByText(v, 'public bone')).toBeVisible()
  // Inner board is part of the link.
  const innerLink = v.getByRole('link', { name: 'Inner sanctum', exact: true })
  await v.getByTestId('canvas').focus()
  await v.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
  await expect(innerLink).toBeFocused()
  await v.keyboard.press('Enter')
  await expect(v.getByTestId('board-name')).toHaveText('Inner sanctum')
  await expect(cardByText(v, 'secret-ish treat')).toBeVisible()
  // Breadcrumbs stop at the shared root (no peeking at the Doghouse).
  await expect(v.getByTestId('crumb')).toHaveText([title])
  // The viewer can't write through the API either.
  expect((await postSync(v.request, { data: { changes: [] } })).status()).toBe(401)
  // Panning still works for viewers.
  const before = await v.getByTestId('world').evaluate((e) => (e as HTMLElement).style.transform)
  const q = await at(v, 0.5, 0.5)
  await v.mouse.move(q.x, q.y)
  await v.mouse.down()
  await v.mouse.move(q.x + 80, q.y + 30, { steps: 4 })
  await v.mouse.up()
  expect(await v.getByTestId('world').evaluate((e) => (e as HTMLElement).style.transform)).not.toBe(before)
})

test('a "this board only" link does not open inner boards', async ({ page, browser }) => {
  await freshBoard(page)
  await page.getByTestId('tool-board').click()
  await page.keyboard.type('Private den')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  const url = await createShare(page, false)
  const v = await stranger(browser, url)
  // A board-only public link conceals child titles behind a generic tile.
  await expect(v.locator('.card-board')).toContainText('Board')
  await expect(v.locator('.card-board')).not.toContainText('Private den')
  await v.locator('.card-board .board-tile').click()
  await expect(v.getByText("This board isn't part of the link.")).toBeVisible()
})

test('an open viewer drops a removed note on refresh', async ({ page, browser }) => {
  await freshBoard(page)
  const card = await addNote(page, 'Temporary packing list')
  await waitForSync(page)
  const viewer = await stranger(browser, await createShare(page))
  const displayed = cardByText(viewer, 'Temporary packing list')
  await expect(displayed).toBeVisible()
  const id = await card.getAttribute('data-card-id')
  expect((await postSync(page.request, { data: { changes: [{ id, patch: { deletedAt: Date.now() } }] } })).ok()).toBe(true)
  await viewer.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(displayed).toHaveCount(0)
})

test('turning a link off makes it 404 immediately', async ({ page, browser }) => {
  await freshBoard(page)
  await addNote(page, 'temporary')
  const url = await createShare(page)
  const v = await stranger(browser, url)
  await expect(cardByText(v, 'temporary')).toBeVisible()

  await page.getByTestId('share-panel').getByTestId('revoke-share').click()
  await expect(page.getByTestId('share-link')).toHaveCount(0)
  await v.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(v.getByTestId('share-gone')).toContainText('gone walkies')
  await expect(cardByText(v, 'temporary')).toHaveCount(0)
  const token = url.split('/s/')[1]
  expect((await v.request.get(`/api/share/${token}`)).status()).toBe(404)
})

test('later edits show up for viewers on reload; trashed cards do not', async ({ page, browser }) => {
  await freshBoard(page)
  const n = await addNote(page, 'will be buried')
  const url = await createShare(page)
  await page.getByTestId('share').click() // close the panel
  await dragBy(page, n, 12, 0)
  await page.keyboard.press('Delete')
  await expect(cardByText(page, 'will be buried')).toHaveCount(0)
  await addNote(page, 'fresh news', 0.7, 0.7)
  await waitForSync(page)
  const v = await stranger(browser, url)
  await expect(cardByText(v, 'fresh news')).toBeVisible()
  await expect(cardByText(v, 'will be buried')).toHaveCount(0)
})

test.describe('image access', () => {
  /** Upload a small image to the current board and return its asset id (via a synced pull). */
  async function addImage(page: Page): Promise<string> {
    const png = await page.evaluate(async () => {
      const c = new OffscreenCanvas(120, 90)
      const ctx = c.getContext('2d')!
      ctx.fillStyle = '#7fa7d1'
      ctx.fillRect(0, 0, 120, 90)
      const buf = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer())
      let s = ''
      for (const b of buf) s += String.fromCharCode(b)
      return btoa(s)
    })
    await page.getByTestId('image-input').setInputFiles({ name: 'x.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
    await expect(page.getByTestId('card-image')).toHaveCount(1)
    await waitForSync(page)
    const board = decodeURIComponent(page.url().split('#/b/')[1])
    const { objects } = (await pullAllObjects(page.request)) as { objects: { boardId?: string; type?: string; content?: { assetId?: string } }[] }
    return objects.find((o) => o.boardId === board && o.type === 'image')!.content!.assetId!
  }

  test('strangers need a share link, and only for images on shared boards', async ({ page, browser }) => {
    await freshBoard(page)
    const shown = await addImage(page)
    const url = await createShare(page)
    const token = url.split('/s/')[1]
    await page.getByTestId('share').click() // close the panel

    // An image on a different, unshared board.
    await freshBoard(page)
    const hidden = await addImage(page)

    const anon = await browser.newContext({ storageState: { cookies: [], origins: [] } })
    viewerContexts.add(anon)
    const get = (path: string) => anon.request.get(path)
    expect((await get(`/api/assets/${shown}/thumb`)).status(), 'no credential').toBe(401)
    const ok = await get(`/api/assets/${shown}/thumb?share=${token}`)
    expect(ok.status(), 'shared image').toBe(200)
    expect(ok.headers()['cache-control']).toContain('private')
    expect((await get(`/api/assets/${hidden}/thumb?share=${token}`)).status(), 'image outside the share').toBe(403)
    expect((await get(`/api/assets/${shown}/thumb?share=nope`)).status(), 'bogus share').toBe(401)
    expect((await get(`/api/assets/${shown}/thumb?t=forged.123.abc`)).status(), 'forged token').toBe(401)

    // The viewer page actually shows it.
    const v = await stranger(browser, url)
    await expect.poll(() => v.getByTestId('card-image').evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0)

    // Turning the link off cuts image access too.
    expect((await page.request.delete(`/api/shares/${token}`)).ok()).toBe(true)
    expect((await get(`/api/assets/${shown}/thumb?share=${token}`)).status(), 'revoked share').toBe(401)
  })

  test('signed-in editors load images with their session', async ({ page }) => {
    await freshBoard(page)
    const id = await addImage(page)
    expect((await page.request.get(`/api/assets/${id}/medium`)).status()).toBe(200)
  })
})

test('a shared table is read-only for viewers: no cell editing, no add strips, no clear', async ({ page, browser }) => {
  await freshBoard(page)
  const { fields } = tableFields(['Pup', 'Treat'], [['Rex', 'Bacon'], ['Mochi', 'Cheese']])
  await seedCards(page, [{ type: 'table', x: 40, y: 40, w: 420, content: { title: 'The pack' }, fields }])
  const url = await createShare(page, true)
  const v = await stranger(browser, url)
  await expect(v.getByTestId('viewer')).toBeVisible()
  const card = v.locator('[data-type=table]')
  await expect(card).toBeVisible()
  expect(await grid(v, card)).toEqual([['Pup', 'Treat'], ['Rex', 'Bacon'], ['Mochi', 'Cheese']])
  await expect(card.getByTestId('table-title')).toHaveText('The pack')
  // Click, click again, double-click, type, delete: nothing is editable.
  await card.locator('tbody td').first().click()
  await card.locator('tbody td').first().click()
  await card.locator('tbody td').first().dblclick()
  await v.keyboard.press('Enter')
  await v.keyboard.type('Hacked')
  await v.keyboard.press('Delete')
  await expect(card).not.toHaveClass(/editing/)
  await expect(v.getByTestId('table-input')).toHaveCount(0)
  await expect(v.getByTestId('table-add-row')).toHaveCount(0)
  await expect(v.getByTestId('table-add-column')).toHaveCount(0)
  await expect(v.getByTestId('selection-bar')).toHaveCount(0)
  expect(await grid(v, card)).toEqual([['Pup', 'Treat'], ['Rex', 'Bacon'], ['Mochi', 'Cheese']])
})
