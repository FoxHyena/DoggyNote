import { seedCards } from './touch.ts'
import { columnFixture } from './column-fixture.ts'
import { FIXTURES } from './ports.ts'
import { postSync } from './helpers.ts'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { cardByText, dragBy, freshBoard, waitForSync } from './helpers.ts'

// PNG export: the picture is the board's bounds (+32 px padding) times the
// scale, and has the cards' colours, the image, the link preview (fetched
// through our proxy) and the connector in the right places.

const PAD = 32
const boardOf = (page: Page) => decodeURIComponent(page.url().split('#/b/')[1])

type World = Record<string, { x: number; y: number; w: number; h: number }>

async function seed(page: Page) {
  await freshBoard(page)
  const board = boardOf(page)
  const png = Buffer.from(
    await page.evaluate(async () => {
      const c = new OffscreenCanvas(64, 48)
      const ctx = c.getContext('2d')!
      ctx.fillStyle = '#d02020'
      ctx.fillRect(0, 0, 64, 48)
      return [...new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer())]
    }),
  )
  const assetId = crypto.randomUUID()
  for (const size of ['thumb', 'small', 'medium', 'full']) {
    expect((await page.request.put(`/api/assets/${assetId}/${size}`, { data: png, headers: { 'content-type': 'image/png' } })).ok()).toBe(true)
  }
  const base = { kind: 'card', boardId: board, z: 1, columnId: null, createdAt: Date.now() }
  const ids = { a: crypto.randomUUID(), b: crypto.randomUUID(), img: crypto.randomUUID(), link: crypto.randomUUID(), conn: crypto.randomUUID() }
  const objs = [
    { ...base, id: ids.a, type: 'note', x: 0, y: 0, w: 260, h: 60, color: 'ball', content: { md: 'Ball note' } },
    { ...base, id: ids.b, type: 'note', x: 500, y: 0, w: 260, h: 60, color: 'sky', content: { md: 'Sky note' } },
    { ...base, id: ids.img, type: 'image', x: 0, y: 300, w: 260, h: 195, color: 'none', content: { assetId, width: 64, height: 48, sizes: ['thumb', 'small', 'medium', 'full'] } },
    {
      ...base,
      id: ids.link,
      type: 'link',
      x: 500,
      y: 300,
      w: 260,
      h: 220,
      color: 'none',
      content: { url: `${FIXTURES}/og-png.html`, status: 'ok', title: 'Green dog', image: `${FIXTURES}/green.png` },
    },
    { id: ids.conn, kind: 'connection', boardId: board, from: ids.a, to: ids.b, arrow: 'end', createdAt: Date.now() },
  ]
  expect((await postSync(page.request, { data: { changes: objs.map((o) => ({ id: o.id, patch: o })) } })).ok()).toBe(true)
  await page.reload()
  await expect(cardByText(page, 'Sky note')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('card-image')).toBeVisible()
  await expect.poll(() => page.locator('.link-image').evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true)
  // Expected bounds must include loaded previews and their measured heights.
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await waitForSync(page)
  return ids
}

/** World rects of the free cards, as laid out (heights are measured). */
const worldRects = (page: Page) =>
  page.evaluate(() => {
    const out: Record<string, { x: number; y: number; w: number; h: number }> = {}
    for (const el of document.querySelectorAll<HTMLElement>('.card.free')) {
      out[el.dataset.cardId!] = { x: parseFloat(el.style.left), y: parseFloat(el.style.top), w: el.offsetWidth, h: el.offsetHeight }
    }
    return out
  })

async function exportWith(page: Page, opts: { scope?: string; scale?: string; background?: string } = {}) {
  await page.getByTestId('board-more').click()
  await page.getByTestId('export').click()
  for (const [k, v] of Object.entries(opts)) await page.getByTestId(`export-${k}-${v}`).click()
  const dl = page.waitForEvent('download')
  await page.getByTestId('export-go').click()
  const d = await dl
  expect(d.suggestedFilename()).toMatch(/\.png$/)
  return readFile((await d.path())!)
}

/** Decodes the PNG in the page; returns its size and RGBA at the given points. */
async function inspect(page: Page, png: Buffer, points: [number, number][]) {
  return page.evaluate(
    async ({ b64, points }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      const c = new OffscreenCanvas(bmp.width, bmp.height)
      const ctx = c.getContext('2d')!
      ctx.drawImage(bmp, 0, 0)
      return { width: bmp.width, height: bmp.height, px: points.map(([x, y]) => [...ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data]) }
    },
    { b64: png.toString('base64'), points },
  )
}

const cssColor = (page: Page, v: string) =>
  page.evaluate((name) => {
    const el = document.createElement('div')
    el.style.color = `var(${name})`
    document.body.append(el)
    const m = getComputedStyle(el).color.match(/\d+/g)!.map(Number)
    el.remove()
    return m.slice(0, 3)
  }, v)

const near = (a: number[], b: number[], tol = 14) => a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) <= tol)

test('export the whole board at 2×: size, colours, image, link preview and connector', async ({ page }) => {
  const ids = await seed(page)
  const r: World = await worldRects(page)
  const all = Object.values(r)
  const minX = Math.min(...all.map((q) => q.x))
  const minY = Math.min(...all.map((q) => q.y))
  const maxX = Math.max(...all.map((q) => q.x + q.w))
  const maxY = Math.max(...all.map((q) => q.y + q.h))
  const png = await exportWith(page, { scope: 'board', scale: '2', background: 'theme' })

  const S = 2
  const at = (wx: number, wy: number): [number, number] => [(wx - (minX - PAD)) * S, (wy - (minY - PAD)) * S]
  const a = r[ids.a]
  const b = r[ids.b]
  const img = r[ids.img]
  const link = r[ids.link]
  const midY = a.y + a.h / 2
  // A short vertical strip across the connector, halfway between the notes.
  const strip = Array.from({ length: 13 }, (_, i) => at((a.x + a.w + b.x) / 2, midY - 6 + i))
  const out = await inspect(page, png, [
    at(a.x + 8, a.y + 6), // ball note background (corner, away from the text)
    at(b.x + 8, b.y + 6), // sky note
    at(img.x + img.w / 2, img.y + img.h / 2), // the red image
    at(link.x + link.w / 2, link.y + 40), // green preview image, via the proxy
    at(minX - PAD + 2, minY - PAD + 2), // padding: canvas background
    ...strip,
  ])
  expect(out.width).toBe(Math.round((maxX - minX + PAD * 2) * S))
  expect(out.height).toBe(Math.round((maxY - minY + PAD * 2) * S))
  const [ball, sky, red, green, bg, ...line] = out.px
  expect(near(ball, await cssColor(page, '--dn-card-ball-bg')), `ball ${ball}`).toBe(true)
  expect(near(sky, await cssColor(page, '--dn-card-sky-bg')), `sky ${sky}`).toBe(true)
  expect(near(red, [208, 32, 32]), `image ${red}`).toBe(true)
  expect(near(green, [60, 154, 95]), `link preview ${green}`).toBe(true)
  expect(near(bg, await cssColor(page, '--dn-bg')), `background ${bg}`).toBe(true)
  expect(line.some((p) => !near(p, bg, 30)), 'connector drawn').toBe(true)
})

test('export just the selection, at 1×, on a transparent background', async ({ page }) => {
  const ids = await seed(page)
  const r: World = await worldRects(page)
  await dragBy(page, cardByText(page, 'Sky note'), 12, 0) // select
  const moved = (await worldRects(page))[ids.b]
  const png = await exportWith(page, { scale: '1', background: 'transparent' }) // scope defaults to the selection
  const out = await inspect(page, png, [
    [2, 2],
    [PAD + 8, PAD + 6],
  ])
  expect(out.width).toBe(moved.w + PAD * 2)
  expect(out.height).toBe(moved.h + PAD * 2)
  expect(out.px[0][3], 'transparent corner').toBe(0)
  expect(near(out.px[1], await cssColor(page, '--dn-card-sky-bg'))).toBe(true)
  expect(r[ids.a]).toBeTruthy()
  // The selection survives the export.
  await expect(cardByText(page, 'Sky note')).toHaveClass(/selected/)
})

test('export is not offered for nothing', async ({ page }) => {
  await freshBoard(page)
  await page.getByTestId('board-more').click()
  await page.getByTestId('export').click()
  await expect(page.getByTestId('export-scope-selection')).toBeDisabled()
  await page.getByTestId('export-go').click()
  await expect(page.getByTestId('export-error')).toContainText('empty')
})

test('export a selected column member without its column or siblings', async ({ page }) => {
  const { kids } = await columnFixture(page, 3)
  const member = page.locator(`[data-card-id="${kids[1]!.id}"]`)
  await member.click()
  await expect(member).toHaveClass(/selected/)
  const size = await member.evaluate(el => ({ w: (el as HTMLElement).offsetWidth, h: (el as HTMLElement).offsetHeight }))
  const png = await exportWith(page, { scope: 'selection', scale: '1', background: 'transparent' })
  const out = await inspect(page, png, [[2, 2], [PAD + 12, PAD + 10], [PAD + 12, PAD - 8]])
  expect([out.width, out.height]).toEqual([size.w + 2 * PAD, size.h + 2 * PAD])
  expect(out.px.map(pixel => pixel[3])).toEqual([0, 255, 0])
  await expect(member).toHaveClass(/selected/)
})

test('mixed exports preserve a column member’s stacking above overlapping free cards', async ({ page }) => {
  const { col, outside, kids } = await columnFixture(page, 1)
  const member = page.locator(`[data-card-id="${kids[0]!.id}"]`)
  const position = await member.evaluate(el => {
    const r = el.getBoundingClientRect(), world = el.closest('.world')!.getBoundingClientRect()
    return { x: Math.round(r.left - world.left), y: Math.round(r.top - world.top) }
  })
  const changes = [
    { id: col, patch: { z: 10 } },
    { id: kids[0]!.id, patch: { color: 'sky' } },
    { id: outside, patch: { x: position.x + 90, y: position.y + 15, z: 2, color: 'ball' } },
  ]
  expect((await postSync(page.request, { data: { changes } })).ok()).toBe(true)
  await page.reload()
  // Select the exposed tip of the lower card, then the overlapping member.
  await page.locator(`[data-card-id="${outside}"]`).click({ position: { x: 245, y: 10 } })
  await member.click({ position: { x: 12, y: 14 }, modifiers: ['Shift'] })
  await expect(page.locator('.card.selected')).toHaveCount(2)
  const png = await exportWith(page, { scope: 'selection', scale: '1', background: 'transparent' })
  const { px } = await inspect(page, png, [[PAD + 145, PAD + 35], [PAD + 310, PAD + 45]])
  expect(near(px[0], await cssColor(page, '--dn-card-sky-bg'))).toBe(true)
  expect(near(px[1], await cssColor(page, '--dn-card-ball-bg'))).toBe(true)
})

for (const theme of ['light', 'dark']) {
  test(`a PNG keeps the blue quote rule and checklist row arrow in ${theme}`, async ({ page }) => {
    await page.addInitScript(mode => localStorage.setItem('doggynote.theme', mode), theme)
    await freshBoard(page, 'Convention weekend')
    const [note, todo] = await seedCards(page, [
      { type: 'note', x: 0, y: 0, w: 230, color: '#285EF6', content: { md: '## Hotel details\n\n> Reservations close on February 16.' } },
      { type: 'todo', x: 350, y: 0, w: 260, content: { title: 'Convention weekend', items: [
        { id: 'train', text: 'Plan the train journey', done: false },
        { id: 'hotel', text: 'Book a room', done: false },
        { id: 'badges', text: 'Pack badges', done: false },
      ] }, fields: { taskScheduled_train: '2027-02-12', taskDue_hotel: '2027-02-16', taskFlag_hotel: true } },
    ])
    const id = crypto.randomUUID()
    expect((await postSync(page.request, { data: { changes: [{ id, patch: { id, kind: 'connection', createdAt: 1,
      boardId: boardOf(page), from: note, fromSide: 'right', to: todo, toSide: 'left', toItemId: 'hotel', arrow: 'end' } }] } })).ok()).toBe(true)
    await page.reload()
    await expect(page.getByTestId('connection-end')).toHaveCount(1)
    await waitForSync(page)
    const relative = async (selector: string) => (await page.waitForFunction(selector => {
      const el = document.querySelector(selector), card = el?.closest<HTMLElement>('.card')
      if (!el || !card?.offsetWidth) return null
      const bounds = card.getBoundingClientRect(), box = el.getBoundingClientRect(), scale = bounds.width / card.offsetWidth
      return { x: (box.left - bounds.left) / scale, y: (box.top - bounds.top + box.height / 2) / scale }
    }, selector)).jsonValue()
    const quote = await relative('.rich blockquote'), target = await relative('[data-row-id="hotel"]')
    const png = await exportWith(page, { scope: 'board', scale: '1', background: 'theme' })
    const points: [number, number][] = [[PAD + quote.x + 1, PAD + quote.y], [1, 1]]
    for (let dy = -3; dy <= 3; dy++) points.push([PAD + 350 - 14, PAD + target.y + dy])
    const { px: [rule, background, ...arrow] } = await inspect(page, png, points)
    expect(near(rule, [255, 255, 255])).toBe(true)
    // Sample the filled triangle, far enough from its antialiased tip to distinguish it from the line.
    const ink = await cssColor(page, '--dn-text-muted')
    expect(near(background, ink)).toBe(false)
    expect(arrow.filter(pixel => near(pixel, ink)).length).toBeGreaterThanOrEqual(4)
    if (process.env.BOARD_FEEDBACK_PREVIEW && test.info().project.name === 'chromium') {
      await mkdir(process.env.BOARD_FEEDBACK_PREVIEW, { recursive: true })
      await writeFile(`${process.env.BOARD_FEEDBACK_PREVIEW}/board-${theme}.png`, png)
    }
  })
}
