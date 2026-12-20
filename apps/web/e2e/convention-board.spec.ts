import { expect, test, type Page } from '@playwright/test'
import { FIXTURES } from './ports.ts'
import { MOD, freshBoard, pullAllObjects, setAccountAppearance, waitForSync } from './helpers.ts'
import { boardOf, seedCards } from './touch.ts'
import { blur, seedConventions, tile } from './convention-fixture.ts'

// A convention from cons.fyi (stand-in: e2e/fixture-server.mjs) becomes a board of its
// own. Its tile on this board opens it and shows the details cons.fyi gave.

test.beforeEach(async ({ page }) => {
  await freshBoard(page)
})

type Saved = { id: string; kind: string; type?: string; boardId?: string; parentId?: string | null; title?: string; purged?: boolean; content?: Record<string, unknown> }
const paste = (page: Page, text: string) =>
  page.evaluate((t) => {
    const dt = new DataTransfer()
    dt.setData('text/plain', t)
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, text)

/** The convention tile on this test's board and the board it opens, as the server has them. */
async function serverConvention(page: Page, id: string, title: string) {
  await waitForSync(page)
  const parent = boardOf(page)
  let card: Saved | undefined, board: Saved | undefined
  await expect.poll(async () => {
    const { objects } = await pullAllObjects(page.request) as { objects: Saved[] }
    card = objects.find(o => o.type === 'board' && o.boardId === parent && o.content?.conventionUrl === `https://cons.fyi/${id}`)
    board = objects.find(o => o.kind === 'board' && o.id === card?.content?.boardId)
    return board?.title
  }, { timeout: 10_000 }).toBe(title)
  return { card: card!, board: board! }
}

/** Right-click a convention card and choose Refresh details. */
async function refreshFromMenu(page: Page, card: ReturnType<Page['locator']>, at: ReturnType<Page['locator']> = card.locator('.board-tile')) {
  await at.click({ button: 'right' })
  await page.getByTestId('refresh-convention').click()
  await expect(page.getByTestId('canvas-context-menu')).toHaveCount(0)
}

test('choosing a convention makes its own board, with the details on its tile, in one undo step', async ({ page }) => {
  await page.getByTestId('tool-smart').click()
  await page.getByRole('button', { name: 'Conventions', exact: true }).click()
  await page.locator('#con-edition').fill('good dog')
  await page.getByRole('button', { name: /Good Dog 2027/ }).click()
  const card = tile(page, 'Good Dog 2027')
  await expect(card.getByTestId('board-title')).toHaveText('Good Dog 2027')
  await expect(card.getByTestId('convention-dates')).toHaveText('2027-02-24 – 2027-02-28')
  await expect(card).toContainText('Pack Hall')
  await expect(card.getByRole('link', { name: 'Organizer website' })).toHaveAttribute('href', `${FIXTURES}/con-site/`)
  await expect(card.getByRole('link', { name: 'cons.fyi' })).toHaveAttribute('href', 'https://cons.fyi/good-dog-2027')
  // Refresh is in the card's menu, not on the tile.
  await expect(card.getByRole('button', { name: 'Refresh details' })).toHaveCount(0)
  await card.click({ button: 'right', position: { x: 30, y: 20 } })
  await expect(page.getByTestId('refresh-convention')).toBeVisible()
  await page.keyboard.press('Escape')
  // The venue opens a map at its address; the address itself isn't spelled out on the tile.
  await expect(card.getByTestId('convention-venue')).toHaveText('Pack Hall')
  await expect(card.getByTestId('convention-venue')).toHaveAttribute('href', `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent('Pack Hall, 2 Kennel Road, Dogtown')}`)
  await expect(card).not.toContainText('Kennel Road')
  // The organizer's app icon (64px) replaces the paw; its 16px favicon is too small to use.
  await expect(card.getByTestId('board-logo')).toBeVisible()
  await expect.poll(() => card.getByTestId('board-logo').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(64)

  const { card: saved, board } = await serverConvention(page, 'good-dog-2027', 'Good Dog 2027')
  expect(board.parentId).toBe(boardOf(page))
  expect(saved.content).toMatchObject({ edition: { id: 'good-dog-2027', name: 'Good Dog 2027', venue: 'Pack Hall', officialUrl: `${FIXTURES}/con-site/` } })
  expect(typeof saved.content?.checkedAt).toBe('number')
  await expect.poll(async () => {
    const { objects } = await pullAllObjects(page.request) as { objects: Saved[] }
    return typeof objects.find(o => o.id === saved.id)?.content?.assetId
  }).toBe('string')

  // One undo takes away both the tile and its board; redo brings both back.
  await page.keyboard.press(`${MOD}+z`)
  await expect(card).toHaveCount(0)
  await waitForSync(page)
  await expect.poll(async () => {
    const { objects } = await pullAllObjects(page.request) as { objects: Saved[] }
    return [saved.id, board.id].map(id => objects.find(o => o.id === id)?.purged)
  }).toEqual([true, true])
  await page.keyboard.press(`${MOD}+Shift+z`)
  await expect(card).toHaveCount(1)

  // The tile is the way in.
  await card.locator('.board-tile').dblclick()
  await expect(page.getByTestId('board-name')).toHaveText('Good Dog 2027')
  expect(page.url()).toContain(encodeURIComponent(board.id))
})

test('a pasted link makes the board at once, and the tile fills in what cons.fyi says', async ({ page }) => {
  await paste(page, 'https://cons.fyi/howl-con-2027')
  const card = tile(page, 'Howl Con 2027')
  await expect(card.getByTestId('convention-dates')).toHaveText('2027-06-05 – 2027-06-06')
  await expect(card).toContainText('Canceled')
  await expect(card.getByTestId('convention-venue')).toHaveText('Den Centre')
  await expect(card.getByTestId('convention-venue')).toHaveAttribute('href', /query=Den%20Centre%2C%201%20Bark%20Street%2C%20Dogtown$/)
  // No organizer site listed: only the cons.fyi page, and no icon to fetch.
  await expect(card.getByRole('link', { name: 'Organizer website' })).toHaveCount(0)
  await expect(card.getByTestId('board-logo')).toHaveCount(0)
  // Named from the id while cons.fyi answered, then from the edition.
  const { card: saved } = await serverConvention(page, 'howl-con-2027', 'Howl Con 2027')
  expect(saved.content).toMatchObject({ edition: { canceled: true, address: '1 Bark Street, Dogtown' } })
})

test('an edition cons.fyi can’t find still gets its board, named from the link', async ({ page }) => {
  const id = `lost-pup-${crypto.randomUUID().slice(0, 8)}`
  await paste(page, `https://cons.fyi/${id}`)
  const title = id.replaceAll('-', ' ')
  const card = tile(page, title)
  await expect(card.getByTestId('board-title')).toHaveText(title)
  await expect(card.getByTestId('convention-details')).toContainText('Couldn’t fetch the details.')
  await expect(card.getByRole('link', { name: 'cons.fyi' })).toHaveAttribute('href', `https://cons.fyi/${id}`)
  // Asking again from the menu still finds nothing, and says so.
  await refreshFromMenu(page, card)
  await expect(page.getByText('cons.fyi doesn’t list this convention.')).toBeVisible()
  const { card: saved } = await serverConvention(page, id, title)
  expect(saved.content?.edition).toBeUndefined()
})

test('in the Inbox a convention link stays a link card, ready to sort onto a board', async ({ page }) => {
  // Every test shares one Inbox: a link of its own.
  const id = `inbox-pup-${crypto.randomUUID().slice(0, 8)}`, url = `https://cons.fyi/${id}`
  await page.getByTestId('toybox-button').click()
  await page.getByTestId('toybox-input').fill(url)
  await page.getByTestId('toybox-input').press('Enter')
  await expect(page.getByTestId('toybox-item').filter({ hasText: id.replaceAll('-', ' ') })).toHaveCount(1)
  await waitForSync(page)
  const { objects } = await pullAllObjects(page.request) as { objects: Saved[] }
  const saved = objects.filter(o => o.content?.url === url || o.content?.conventionUrl === url)
  expect(saved).toHaveLength(1)
  expect(saved[0]).toMatchObject({ type: 'link', content: { siteName: 'cons.fyi' } })
  expect(saved[0]!.boardId?.startsWith('toybox:')).toBe(true)
})

test('convention link cards made before boards keep their details and refresh', async ({ page }) => {
  const edition = { id: 'good-dog-2027', name: 'Good Dog 2027', startDate: '2027-02-24', endDate: '2027-02-28', venue: 'Old Hall' }
  await seedCards(page, [{ type: 'link', w: 260, content: { url: 'https://cons.fyi/good-dog-2027', siteName: 'cons.fyi', title: 'Good Dog 2027', status: 'ok', edition, checkedAt: 1 } }])
  const card = page.locator('[data-type=link]', { hasText: 'Good Dog 2027' })
  await expect(card).toContainText('Old Hall')
  await refreshFromMenu(page, card, card.getByText('Old Hall'))
  await expect(card).toContainText('Pack Hall')
  await expect(page.locator('[data-type=board]')).toHaveCount(0)
})

test('a shared board shows the convention details to viewers, with no way to refresh them', async ({ page, browser }) => {
  await paste(page, 'https://cons.fyi/good-dog-2027')
  await expect(tile(page, 'Good Dog 2027')).toContainText('Pack Hall')
  await serverConvention(page, 'good-dog-2027', 'Good Dog 2027')
  const { share } = await (await page.request.post('/api/shares', { data: { boardId: boardOf(page) } })).json()
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  const v = await ctx.newPage()
  await v.goto(`/s/${share.token}`)
  const card = tile(v, 'Good Dog 2027')
  await expect(card).toContainText('Pack Hall')
  await expect(card.getByTestId('convention-dates')).toHaveText('2027-02-24 – 2027-02-28')
  await card.click({ button: 'right', position: { x: 30, y: 20 } })
  await expect(v.getByTestId('refresh-convention')).toHaveCount(0)
  await ctx.close()
})

// Screenshots for the pull request: QA_SHOTS=1 pnpm exec playwright test convention-board
test('screenshots of convention tiles, light and dark', async ({ page }, testInfo) => {
  test.skip(!process.env.QA_SHOTS, 'Only when taking PR screenshots')
  await seedConventions(page)
  for (const mode of ['Light', 'Dark'] as const) {
    await setAccountAppearance(page, mode)
    await blur(page)
    await page.screenshot({ path: `../../docs/qa/convention-board/desktop-${testInfo.project.name}-${mode.toLowerCase()}.png` })
  }
})
