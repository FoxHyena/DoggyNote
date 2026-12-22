import { createSocket } from 'node:dgram'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test, type Page } from '@playwright/test'
import { MOD, camera, clickEmpty, freshBoard, waitForSync } from './helpers.ts'
import { API_PORT } from './ports.ts'
import { seedCards } from './touch.ts'

// Prototype: a sandboxed page inside a card (docs/extensions-prototype.md).

const card = (page: Page) => page.getByTestId('extension-card').first()
const frame = (page: Page) => page.frameLocator('[data-testid=extension-frame]').first()
const ready = (page: Page) => expect(page.locator('[data-testid=extension-frame][data-ready]').first()).toBeAttached()
const seed = (page: Page, { data = {}, ...content }: { data?: Record<string, unknown>; [k: string]: unknown }, extra: object[] = []) =>
  seedCards(page, [{ type: 'extension', x: 40, y: 40, w: 300, content, fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [`ext_${k}`, v])) }, ...extra] as never)

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('doggynote.proto.extensions', '1'))
  await freshBoard(page)
})

test('double-click uses the card, Escape leaves, one undo restores it, and the data syncs', async ({ page }) => {
  await seed(page, { extension: 'counter' })
  await ready(page)
  await card(page).dblclick()
  await frame(page).getByRole('button', { name: 'Add one' }).click()
  await frame(page).getByRole('button', { name: 'Add one' }).click()
  await frame(page).getByLabel('Name').fill('Rex')
  await expect(frame(page).locator('#n')).toHaveText('2')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('extension-frame')).toHaveAttribute('inert', '')
  await waitForSync(page)
  await page.reload()
  await ready(page)
  await expect(frame(page).locator('#n')).toHaveText('2')
  await expect(frame(page).getByLabel('Name')).toHaveValue('Rex')

  await card(page).dblclick()
  await frame(page).getByRole('button', { name: 'Add one' }).click()
  await expect(frame(page).locator('#n')).toHaveText('3')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('extension-frame')).toHaveAttribute('inert', '')
  await page.keyboard.press(`${MOD}+z`)
  await expect(frame(page).locator('#n')).toHaveText('2')
})

test('until it is in use, drag moves the card and the wheel pans the board', async ({ page }) => {
  await seed(page, { extension: 'counter' })
  await ready(page)
  const before = (await card(page).boundingBox())!
  await page.mouse.move(before.x + 100, before.y + 40)
  await page.mouse.down()
  await page.mouse.move(before.x + 220, before.y + 120, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => Math.round((await card(page).boundingBox())!.x - before.x)).toBeGreaterThan(90)
  const at = (await card(page).boundingBox())!, cam = await camera(page)
  await page.mouse.move(at.x + 60, at.y + 60)
  await page.mouse.wheel(0, 120)
  await expect.poll(async () => JSON.stringify(await camera(page))).not.toBe(JSON.stringify(cam))
  // In use, a pinch still zooms the board, not the browser page.
  await card(page).dblclick()
  const box = (await card(page).boundingBox())!
  await page.mouse.move(box.x + 60, box.y + 100)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -60)
  await page.keyboard.up('Control')
  await expect.poll(async () => (await camera(page)).zoom).toBeGreaterThan(1)
})

// The Worker also serves the built app, with the real security headers the site sends.
for (const [where, base] of [['preview build', ''], ['site headers', `http://localhost:${API_PORT}`]] as const) {
  test(`a hostile page gets nothing: ${where}`, async ({ page }) => {
    // What really arrives, not what the browser says it tried.
    const outside: string[] = []
    const server = createServer((req, res) => { outside.push(req.url!); res.setHeader('access-control-allow-origin', '*'); res.end('ok') })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const target = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    await seed(page, { extension: 'probe', query: `target=${encodeURIComponent(target)}&leave=1`, height: 420 })
    if (base) {
      // Seeding already ran the card on the preview build, which has no security headers: start clean.
      const hash = new URL(page.url()).hash
      await page.goto('about:blank')
      await page.waitForTimeout(500)
      outside.length = 0
      await page.goto(`${base}/${hash}`)
    }
    const el = page.getByTestId('extension-frame')
    await expect(el).toHaveAttribute('data-probe', /webrtc/, { timeout: 30_000 })
    const r = JSON.parse((await el.getAttribute('data-probe'))!) as Record<string, string>
    console.log(where, test.info().project.name, JSON.stringify(r))
    for (const k of ['cookie', 'storage', 'parentDom', 'topNavigate', 'apiFetch', 'outsideFetch', 'outsideImage', 'popup']) expect.soft(r[k], k).toMatch(/^blocked/)
    // Its write while nobody was using the card was refused.
    expect(await page.evaluate(async (id) => {
      const res = await fetch('/api/sync', { headers: { 'x-doggynote-protocol': '4' } })
      return JSON.stringify(await res.json()).includes('hacked') ? id : null
    }, 'written')).toBeNull()
    console.log(where, test.info().project.name, 'outside requests', JSON.stringify(outside))
    server.close()
    if (base) expect(outside).toEqual([])
    expect(page.url()).toContain('#/b/')
  })
}

for (const using of ['note', 'extension'] as const) {
  test(`an idle page that grabs the keyboard is stopped: typing in a ${using}`, async ({ page }) => {
    let caught = '', grabbing = false
    page.on('console', (m) => { if (m.text().startsWith('STOLEN ')) caught = m.text().slice(7); if (m.text() === 'GRABBING') grabbing = true })
    // The probe spends about 3 seconds on its other attempts first.
    await seedCards(page, [
      { type: 'extension', x: 40, y: 40, w: 300, content: { extension: 'probe', query: 'grab=4000' } },
      { type: 'extension', x: 40, y: 240, w: 300, content: { extension: 'counter' } },
      { type: 'note', x: 400, y: 40, w: 280, content: { md: 'hello' } },
    ] as never)
    const name = page.frameLocator('[src$=counter]').getByLabel('Name')
    await expect(page.locator('[data-testid=extension-frame][data-ready]')).toHaveCount(2)
    if (using === 'note') {
      await page.getByText('hello').dblclick()
      await page.keyboard.press('End')
    } else {
      // Not by position: cards at the same height are in no fixed order.
      await page.getByTestId('extension-card').filter({ has: page.locator('[src$=counter]') }).dblclick()
      await name.click()
      // Only the page in use runs, so there's nothing to grab with.
      await expect(page.getByTestId('extension-frame')).toHaveCount(1)
      await page.keyboard.type('secretdone', { delay: 40 })
      await expect(name).toHaveValue('secretdone')
      expect(caught).toBe('')
      // It's back afterwards.
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('extension-frame')).toHaveCount(2)
      return
    }
    let typed = ''
    for (let i = 0; i < 400 && (!grabbing || i % 26); i++) { const key = String.fromCharCode(97 + (i % 26)); typed += key; await page.keyboard.press(key); await page.waitForTimeout(40) }
    expect(grabbing).toBe(true)
    typed += 'done'
    await page.keyboard.type('done', { delay: 40 })
    console.log('keyboard', test.info().project.name, 'typed', typed.length, 'caught', caught.length)
    // A key or two can land before we notice. Never more, and typing carries on where it was.
    expect(caught.length).toBeLessThanOrEqual(2)
    await expect(page.locator('.cm-content')).toContainText('done')
    await expect(page.getByText(/tried to take over the keyboard/)).toHaveCount(caught || test.info().project.name === 'chromium' ? 1 : 0)
  })
}

test('can the frame reach out over WebRTC? (recorded, not enforced)', async ({ page }) => {
  let packets = 0
  const stun = createSocket('udp4')
  stun.on('message', () => { packets++ })
  await new Promise<void>((done) => stun.bind(0, '127.0.0.1', done))
  await seed(page, { extension: 'counter' })
  await ready(page)
  const inner = page.frames().find((f) => f.url().includes('/extension-frames/counter'))!
  for (const route of ['direct', 'child frame', 'srcdoc script'] as const) {
    packets = 0
    const state = await inner.evaluate(async ({ port, route }) => {
      let w = window as Window & typeof globalThis
      if (route === 'srcdoc script') {
        // A child running its own script needs no access from us: it gets untouched globals.
        const f = document.createElement('iframe')
        const heard = new Promise<string>((r) => { addEventListener('message', (e) => { if (e.source === f.contentWindow) r(String(e.data)) }); setTimeout(() => r('child never ran'), 4000) })
        try { f.srcdoc = `<script>(async()=>{try{const pc=new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:${port}'}]});pc.createDataChannel('x');await pc.setLocalDescription(await pc.createOffer());setTimeout(()=>parent.postMessage('ran '+pc.iceGatheringState,'*'),2500)}catch(e){parent.postMessage('blocked '+e.name,'*')}})()<\/script>` } catch (e) { return `refused: ${(e as Error).name}` }
        document.body.append(f)
        return heard
      }
      if (route === 'child frame') { const f = document.createElement('iframe'); document.body.append(f); if (!f.contentWindow) return 'no child'; w = f.contentWindow as typeof w }
      try {
        if (!w.RTCPeerConnection) return 'absent'
        const pc = new w.RTCPeerConnection({ iceServers: [{ urls: `stun:127.0.0.1:${port}` }] })
        pc.createDataChannel('x')
        await pc.setLocalDescription(await pc.createOffer())
        await new Promise((r) => setTimeout(r, 2500))
        return pc.iceGatheringState
      } catch (e) { return `blocked: ${(e as Error).name}` }
    }, { port: (stun.address() as AddressInfo).port, route })
    console.log('webrtc', test.info().project.name, route, state, 'packets', packets)
  }
  stun.close()
})

test('only so many frames run at once; the rest show their summary', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('doggynote.proto.extensionLimit', '2'))
  await seed(page, { extension: 'counter', summary: 'one' }, [2, 3, 4].map((n) => ({ type: 'extension', x: 40, y: 40 + (n - 1) * 130, w: 300, content: { extension: 'counter', summary: `card ${n}`, height: 110 } })))
  await expect(page.getByTestId('extension-frame')).toHaveCount(2)
  await expect(page.getByTestId('extension-summary')).toHaveCount(2)
  const parked = page.getByTestId('extension-card').filter({ has: page.getByTestId('extension-summary') }).first()
  // The one being used always runs, and the others make way while it does.
  await parked.dblclick()
  await expect(page.getByTestId('extension-frame')).toHaveCount(1)
  await expect(page.getByTestId('extension-frame')).not.toHaveAttribute('inert', '')
  await expect(page.getByTestId('extension-summary')).toHaveCount(3)
  // It takes an idle card's place, so the limit still holds afterwards. (Its page has to load before it can hear Escape.)
  await ready(page)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('extension-frame')).toHaveCount(2)
  await expect(page.getByTestId('extension-summary')).toHaveCount(2)
})

declare const dn: { data: Record<string, unknown>; send: (message: object) => void; set: (values: object, summary?: string) => void }
const inside = (page: Page) => page.frames().find((f) => f.url().includes('/extension-frames/counter'))!

for (const how of ['Escape', 'a press on the board'] as const) {
  test(`a field that saves on change keeps its text when you leave with ${how}`, async ({ page }) => {
    await seed(page, { extension: 'counter', data: { name: 'Rex' } })
    await ready(page)
    await inside(page).evaluate(() => {
      const field = document.getElementById('name') as HTMLInputElement
      field.oninput = null
      field.onchange = () => dn.set({ name: field.value })
    })
    const name = frame(page).getByLabel('Name')
    await card(page).dblclick()
    await name.fill('Biscuit')
    if (how === 'Escape') await name.press('Escape')
    else await clickEmpty(page)
    await expect(page.getByTestId('extension-frame')).toHaveAttribute('inert', '')
    await expect(name).toHaveValue('Biscuit')
    // Too late now: the page is idle again.
    await page.waitForTimeout(700)
    await inside(page).evaluate(() => dn.send({ type: 'set', data: { name: 'late' } }))
    await waitForSync(page)
    await page.reload()
    await ready(page)
    await expect(name).toHaveValue('Biscuit')
    // A session of use is one undo step, even when its only change came last.
    await card(page).dblclick()
    await name.fill('Milo')
    await name.press('Escape')
    await expect(name).toHaveValue('Milo')
    await expect(page.getByTestId('extension-frame')).toHaveAttribute('inert', '')
    await page.keyboard.press(`${MOD}+z`)
    await expect(name).toHaveValue('Biscuit')
  })
}

test('odd messages from a page in use are limited: zoom and size', async ({ page }) => {
  await seed(page, { extension: 'counter', summary: 'start' })
  await ready(page)
  await card(page).dblclick()
  await expect(page.getByTestId('extension-frame')).not.toHaveAttribute('inert', '')
  // What was measured is what's kept: a Map's contents don't count as JSON, so they aren't stored either.
  await inside(page).evaluate(() => {
    dn.send({ type: 'set', data: { text: 'x'.repeat(40_000) }, summary: 'too big' })
    dn.send({ type: 'set', data: { count: 5, extra: new Map([['x', 'x'.repeat(40_000)]]) }, summary: 'fits' })
  })
  await expect(page.getByTestId('extension-frame')).toHaveAttribute('title', 'fits')
  await expect.poll(() => inside(page).evaluate(() => JSON.stringify(dn.data) + (dn.data.extra instanceof Map))).toBe('{"count":5,"extra":{}}false')
  await inside(page).evaluate(() => { for (const dy of [-1e9, 1e9]) dn.send({ type: 'zoom', dy, x: 1e300, y: -1e300 }) })
  await page.waitForTimeout(300)
  await page.keyboard.press('Escape')
  const box = (await page.getByTestId('canvas').boundingBox())!, was = (await camera(page)).zoom
  await page.mouse.move(box.x + 300, box.y + 200)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, 40)
  await page.keyboard.up('Control')
  await expect.poll(async () => (await camera(page)).zoom).toBeLessThan(was)
  await expect(card(page)).toBeVisible()
})

test('a trackpad pinch over a page in use zooms the board (Safari and the Mac app)', async ({ page }) => {
  await seed(page, { extension: 'counter' })
  await ready(page)
  await card(page).dblclick()
  await expect(page.getByTestId('extension-frame')).not.toHaveAttribute('inert', '')
  const was = (await camera(page)).zoom
  // Playwright can't pinch a trackpad. These are the events WebKit sends for one.
  const stopped = await inside(page).evaluate(() => ['gesturestart', 'gesturechange'].map((type, i) => {
    const e = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { scale: i ? 1.5 : 1, clientX: 40, clientY: 40 })
    document.body.dispatchEvent(e)
    return e.defaultPrevented
  }))
  expect(stopped).toEqual([true, true])
  await expect.poll(async () => (await camera(page)).zoom / was).toBeCloseTo(1.5, 1)
})

test('a picture of the board shows what the card says, not an empty box', async ({ page }) => {
  await seed(page, { extension: 'counter', summary: 'Three good dogs' })
  await ready(page)
  await page.getByTestId('board-more').click()
  await page.getByTestId('export').click()
  await page.getByTestId('export-scope-board').click()
  const download = page.waitForEvent('download')
  await page.getByTestId('export-go').click()
  const png = await readFile((await (await download).path())!, 'base64')
  // The card's top left corner, where its line is: an empty box has one colour there.
  const colours = await page.evaluate(async (png) => {
    const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))]))
    const context = new OffscreenCanvas(picture.width, picture.height).getContext('2d')!
    context.drawImage(picture, 0, 0)
    const scale = picture.width / 364, { data } = context.getImageData(40 * scale, 40 * scale, 150 * scale, 30 * scale)
    const seen = new Set<number>()
    for (let i = 0; i < data.length; i += 4) seen.add(data[i])
    return seen.size
  }, png)
  expect(colours).toBeGreaterThan(5)
  await expect(page.locator('.ext-picture')).toHaveCount(0)
})
