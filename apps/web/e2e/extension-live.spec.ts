import { expect, test, type Browser, type Page } from '@playwright/test'
import { MOD, freshBoard, postSync, waitForSync } from './helpers.ts'
import { seedCards } from './touch.ts'

// Prototype: several people using one extension at the same time (docs/extensions-prototype.md).

declare const dn: { data: Record<string, unknown>; set: (values: object, summary?: string) => void; broadcast: (message: unknown) => void; onMessage: (message: unknown, from: string) => void }
const inside = (page: Page) => page.frames().find((f) => f.url().includes('/extension-frames/'))!
const frame = (page: Page) => page.frameLocator('[data-testid=extension-frame]').first()
// Also runs inside the frame, which has no storage. WebKit joins these scripts into one, so an error here would stop the rest.
const switchOn = () => { try { localStorage.setItem('doggynote.proto.extensions', '1') } catch { /* the frame */ } }
const live = async (page: Page) => {
  await expect(page.locator('[data-testid=extension-frame][data-ready]')).toBeAttached()
  await expect(page.getByTestId('collaborators')).toBeVisible()
}
async function use(page: Page) {
  await page.getByTestId('extension-card').first().dblclick()
  await expect(page.getByTestId('extension-frame')).not.toHaveAttribute('inert', '')
}

const userId = async (page: Page) => ((await (await page.request.get('/api/me')).json()) as { user: { id: string } }).user.id

/** A second person with the same board open. `ahead` sets their device's clock wrong by that much. */
async function withFriend(page: Page, browser: Browser, extension: string, run: (friend: Page, board: string, card: string, frames: string[]) => Promise<void>, { permission = 'edit', ahead = 0 } = {}) {
  await page.addInitScript(switchOn)
  await freshBoard(page)
  // Not under the shared home that freshBoard uses: both accounts can always edit everything there.
  const board = crypto.randomUUID()
  await postSync(page.request, { data: { changes: [{ id: board, patch: { id: board, kind: 'board', parentId: `home:${await userId(page)}`, title: 'Private', icon: 'paw', color: 'gold', createdAt: Date.now() } }] } })
  await page.goto(`/#/b/${board}`)
  await page.reload()
  await expect(page.getByTestId('board-name')).toHaveText('Private')
  const [card] = await seedCards(page, [{ type: 'extension', x: 40, y: 40, w: 320, content: { extension } }] as never)
  await waitForSync(page)
  expect((await page.request.post(`/api/boards/${board}/members`, { data: { username: 'fido', permission, includeChildren: false } })).ok()).toBe(true)
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, extraHTTPHeaders: { 'x-doggynote-protocol': '4' } })
  try {
    await context.addInitScript(switchOn)
    if (ahead) await context.addInitScript((ms) => { const now = Date.now; Date.now = () => now() + ms }, ahead)
    expect((await context.request.post('/api/auth/login', { data: { username: 'fido', password: 'fetchfetch' } })).ok()).toBe(true)
    const friend = await context.newPage()
    // Everything the server sends their app, live messages included.
    const frames: string[] = []
    friend.on('websocket', (ws) => ws.on('framereceived', (f) => frames.push(String(f.payload))))
    await friend.goto(page.url())
    for (const p of [page, friend]) await live(p)
    // Both are in the room once each sees the other.
    await page.getByTestId('collaborators').click()
    await expect(page.getByTestId('participant')).toHaveCount(2)
    await page.keyboard.press('Escape')
    await run(friend, board, card!, frames)
  } finally { await context.close() }
}

test('two people using one card see each other’s changes, and undo only takes back your own', async ({ page, browser }) => {
  await withFriend(page, browser, 'counter', async (friend) => {
    const add = (p: Page) => frame(p).getByRole('button', { name: 'Add one' }).click()
    const count = (p: Page) => frame(p).locator('#n')
    await use(page)
    await add(page)
    // Watching is enough to see it.
    await expect(count(friend)).toHaveText('1')
    await use(friend)
    for (let n = 2; n <= 5; n++) {
      await add(n % 2 ? page : friend)
      for (const p of [page, friend]) await expect(count(p)).toHaveText(String(n))
    }
    // Different values, changed at the same moment: both stay.
    await Promise.all([frame(page).getByLabel('Name').fill('Rex'), add(friend)])
    for (const p of [page, friend]) {
      await expect(count(p)).toHaveText('6')
      await expect(frame(p).getByLabel('Name')).toHaveValue('Rex')
    }
    await page.keyboard.press('Escape')
    await friend.keyboard.press('Escape')
    await expect(page.getByTestId('extension-frame')).toHaveAttribute('inert', '')
    await page.keyboard.press(`${MOD}+z`)
    // The name was mine; the count was last changed by my friend.
    for (const p of [page, friend]) {
      await expect(frame(p).getByLabel('Name')).toHaveValue('')
      await expect(count(p)).toHaveText('6')
    }
    // Theirs takes back their own last change, not the ones I made before it.
    await friend.keyboard.press(`${MOD}+z`)
    for (const p of [page, friend]) await expect(count(p)).toHaveText('5')
  })
})

test('a value removed for one person is gone for everyone, however many go at once', async ({ page, browser }) => {
  await withFriend(page, browser, 'counter', async (friend) => {
    const names = (p: Page) => inside(p).evaluate(() => Object.keys(dn.data).length)
    await use(page)
    const fill = (from: number) => inside(page).evaluate((n) => dn.set(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`v${n + i}`, i]))), from)
    await fill(0)
    await expect.poll(() => names(friend)).toBe(60)
    // 60 removed and 60 added in one save.
    await inside(page).evaluate(() => dn.set(Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`v${i}`, i < 60 ? null : i]))))
    await expect.poll(() => inside(friend).evaluate(() => Object.keys(dn.data).every((k) => +k.slice(1) >= 60) && Object.keys(dn.data).length)).toBe(60)
  })
})

test('live messages reach everyone at once, in order, and are never saved', async ({ page, browser }) => {
  await withFriend(page, browser, 'counter', async (friend, board, _card, frames) => {
    const listen = (p: Page) => inside(p).evaluate(() => { const got: unknown[] = []; Object.assign(window, { got }); dn.onMessage = (m) => got.push(m) })
    const got = (p: Page) => inside(p).evaluate(() => (window as unknown as { got: unknown[] }).got)
    await listen(page); await listen(friend)
    // Someone only watching can't send.
    await inside(friend).evaluate(() => dn.broadcast('from an idle page'))
    await use(page)
    const pushes: string[] = []
    page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/sync')) pushes.push(r.url()) })
    await inside(page).evaluate(async () => { for (let i = 0; i < 40; i++) { dn.broadcast(i); await new Promise((r) => setTimeout(r, 15)) } })
    await expect.poll(() => got(friend)).toEqual(Array.from({ length: 40 }, (_, i) => i))
    expect(await got(page)).toEqual([])
    expect(pushes).toEqual([])

    // Taken off the board, they get nothing more.
    expect(frames.some((f) => f.includes('"ext"'))).toBe(true)
    expect((await page.request.delete(`/api/boards/${board}/people/${await userId(friend)}`)).ok()).toBe(true)
    await page.waitForTimeout(1200)
    await inside(page).evaluate(() => dn.broadcast('secret'))
    await page.waitForTimeout(800)
    expect(frames.filter((f) => f.includes('secret'))).toEqual([])
  })
})

test('the room refuses live messages from viewers, for other cards, and floods', async ({ page, browser }) => {
  await withFriend(page, browser, 'counter', async (friend, board, card) => {
    /** Straight to the server, as a tampered app would. Returns what everyone else on the board was sent. */
    const attack = async (from: Page, to: Page, frames: object[]) => {
      const connect = (p: Page) => p.evaluateHandle(async (id) => {
        const { ticket } = await (await fetch(`/api/boards/${id}/live-ticket`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-doggynote-protocol': '4' }, body: '{}' })).json() as { ticket: string }
        const ws = new WebSocket(`${location.origin.replace('http', 'ws')}/api/boards/${id}/live`), got: string[] = []
        await new Promise<void>((yes) => {
          ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', ticket }))
          ws.onmessage = (e) => { const m = JSON.parse(e.data as string) as { type: string }; if (m.type === 'ready') yes(); if (m.type === 'ext') got.push(e.data as string) }
        })
        return { ws, got }
      }, board)
      const a = await connect(from), b = await connect(to)
      await a.evaluate(({ ws }, list) => { for (const f of list) ws.send(JSON.stringify(f)) }, frames)
      await to.waitForTimeout(800)
      const got = await b.evaluate(({ ws, got }) => { ws.close(); return got })
      await a.evaluate(({ ws }) => ws.close())
      return got.length
    }
    const message = (id: string) => ({ type: 'ext', id, messages: ['hi'] })
    expect(await attack(friend, page, [message(card)])).toBe(0)
    expect(await attack(page, friend, [message(card)])).toBe(1)
    expect(await attack(page, friend, [message('no-such-card'), message(board), { type: 'ext', id: card, messages: ['x'.repeat(9000)] }])).toBe(0)
    const passed = await attack(page, friend, Array.from({ length: 200 }, () => message(card)))
    expect(passed).toBeGreaterThan(0)
    expect(passed).toBeLessThanOrEqual(60)
  }, { permission: 'view' })
})

test('a shared timer shows the same time for everyone, even when a clock is wrong', async ({ page, browser }) => {
  await withFriend(page, browser, 'timer', async (friend) => {
    const seconds = async (p: Page) => { const [m, s] = (await frame(p).getByRole('timer').innerText()).split(':').map(Number) as [number, number]; return m * 60 + s }
    const button = (p: Page, name: string) => frame(p).getByRole('button', { name })
    await expect(frame(friend).getByRole('timer')).toHaveText('5:00')
    await use(page)
    await button(page, 'Start').click()
    await expect(button(friend, 'Pause')).toBeVisible()
    await expect.poll(() => seconds(friend)).toBeLessThan(299)
    const [mine, theirs] = await Promise.all([seconds(page), seconds(friend)])
    expect(Math.abs(mine - theirs)).toBeLessThanOrEqual(1)
    // Either of them can stop it.
    await use(friend)
    await button(friend, 'Pause').click()
    await expect(button(page, 'Start')).toBeVisible()
    expect(await seconds(page)).toBe(await seconds(friend))
    await button(page, 'Reset').click()
    await expect(frame(friend).getByRole('timer')).toHaveText('5:00')
  }, { ahead: 10 * 60_000 })
})

test('a page that saves in a loop is slowed down, and its last value is kept', async ({ page }) => {
  await page.addInitScript(switchOn)
  await freshBoard(page)
  await seedCards(page, [{ type: 'extension', x: 40, y: 40, w: 320, content: { extension: 'counter' } }] as never)
  await live(page)
  await use(page)
  let pushes = 0
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/sync')) pushes++ })
  await inside(page).evaluate(async () => { for (let i = 1; i <= 400; i++) { dn.set({ count: i }); await new Promise((r) => setTimeout(r, 5)) } })
  expect(pushes).toBeLessThanOrEqual(20)
  await page.keyboard.press('Escape')
  await waitForSync(page)
  await page.reload()
  await live(page)
  await expect(frame(page).locator('#n')).toHaveText('400')
})
