import { expect, test, type Page } from '@playwright/test'
import { MOD, at, camera, cardByText, freshBoard, waitForSync } from './helpers.ts'
import { closeKeyboard, fakeKeyboard, note, pinch, seedCards, setCamera, tap, tapEmpty, tapOn, touchAddNote, touchDrag } from './touch.ts'

// Editing on a phone: two taps to type, the card glides to a readable size,
// a note's formatting rides above the keyboard, and closing the keyboard (or
// tapping the board) finishes and brings the board back.

test.beforeEach(async ({ page }) => {
  await freshBoard(page)
})

const fontSize = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize))

test('tap, tap, type, tap the board: the note glides into view and back', async ({ page }) => {
  await seedCards(page, [note('Shopping', 300, 500)])
  await setCamera(page, { x: -20, y: -20, zoom: 0.5 })
  const before = await camera(page)
  const card = cardByText(page, 'Shopping')
  await tapOn(page, card)
  await tapOn(page, card)
  const editor = page.getByTestId('note-editor')
  await expect(editor).toBeVisible()
  await expect(page.getByTestId('edit-dock')).toBeVisible()
  // Formatting only: closing the keyboard is how you finish.
  await expect(page.getByTestId('edit-dock').locator('button:not(.fmt)')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Done' })).toHaveCount(0)
  await expect(page.getByTestId('format-bar')).toHaveCount(0)
  // Readable, near the top of the screen, fully across.
  await expect.poll(async () => (await camera(page)).zoom).toBeGreaterThanOrEqual(0.9)
  const canvas = (await page.getByTestId('canvas').boundingBox())!
  await expect.poll(async () => (await card.boundingBox())!.y - canvas.y).toBeLessThan(40)
  const box = (await card.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(canvas.x)
  expect(box.x + box.width).toBeLessThanOrEqual(canvas.x + canvas.width)

  await page.keyboard.press('End')
  await page.keyboard.type(' list')
  await page.getByTestId('dock-fmt-heading').tap()
  await expect(editor.locator('.cm-md-h2')).toHaveText('Shopping list')
  await tapEmpty(page)
  await expect(editor).toHaveCount(0)
  await expect(cardByText(page, 'Shopping list').locator('.md-h2')).toBeVisible()
  await expect.poll(async () => (await camera(page)).zoom).toBeCloseTo(before.zoom, 2)
  await waitForSync(page)
  await page.reload()
  await expect(cardByText(page, 'Shopping list')).toBeVisible()
})

test('the keyboard’s own ✓ (a blur) finishes a note', async ({ page }) => {
  await seedCards(page, [note('Walkies', 300, 500), note('Dinner', 300, 50)])
  await setCamera(page, { x: -20, y: -20, zoom: 0.5 })
  const before = await camera(page)
  const card = cardByText(page, 'Walkies')
  await tapOn(page, card)
  await tapOn(page, card)
  const editor = page.getByTestId('note-editor')
  await expect(editor).toBeFocused()
  expect(await page.evaluate(() => scrollY)).toBe(0)
  await page.keyboard.press('End')
  await page.keyboard.type(' at six')
  // Formatting from the dock keeps the edit going.
  await page.getByTestId('dock-fmt-bold').tap()
  await page.waitForTimeout(100)
  await expect(page.getByTestId('edit-dock')).toBeVisible()
  await closeKeyboard(page)
  await expect(page.getByTestId('edit-dock')).toHaveCount(0)
  await expect(editor).toHaveCount(0)
  await expect(cardByText(page, 'Walkies at six')).not.toHaveClass(/selected/)
  await expect.poll(async () => JSON.stringify(await camera(page))).toBe(JSON.stringify(before))
  expect(await page.evaluate(() => scrollY)).toBe(0)
  await waitForSync(page)
  await page.reload()
  await expect(cardByText(page, 'Walkies at six')).toBeVisible()
})

test('tapping another card while typing finishes the note and selects that card', async ({ page }) => {
  await seedCards(page, [note('Ball', 0, 0), note('Rope', 0, 160)])
  await tapOn(page, cardByText(page, 'Ball'))
  await tapOn(page, cardByText(page, 'Ball'))
  await expect(page.getByTestId('note-editor')).toBeFocused()
  await expect(page.getByTestId('edit-dock')).toBeVisible()
  await tapOn(page, cardByText(page, 'Rope'))
  await expect(page.getByTestId('note-editor')).toHaveCount(0)
  await page.waitForTimeout(100)
  await expect(cardByText(page, 'Rope')).toHaveClass(/selected/)
})

test('closing the keyboard finishes the edit, even when focus stays (Android back)', async ({ page }) => {
  await seedCards(page, [note('Fetch', 300, 400)])
  await setCamera(page, { x: -20, y: -20, zoom: 0.5 })
  const before = await camera(page)
  const card = cardByText(page, 'Fetch')
  await tapOn(page, card)
  await tapOn(page, card)
  const editor = page.getByTestId('note-editor')
  await expect(editor).toBeFocused()
  // A hardware keyboard: no on-screen one ever opened, so a full-height viewport keeps the edit.
  await fakeKeyboard(page, false)
  await page.waitForTimeout(100)
  await expect(editor).toBeFocused()
  await fakeKeyboard(page, true)
  await page.keyboard.press('End')
  await page.keyboard.type(' ball')
  await page.waitForTimeout(100)
  await expect(editor).toBeVisible()
  // The keyboard goes away; nothing blurs.
  await fakeKeyboard(page, false)
  await expect(editor).toHaveCount(0)
  await expect(page.getByTestId('edit-dock')).toHaveCount(0)
  await expect(cardByText(page, 'Fetch ball')).not.toHaveClass(/selected/)
  await expect.poll(async () => JSON.stringify(await camera(page))).toBe(JSON.stringify(before))
})

test('an editor touch released outside the canvas cannot lock input after keyboard dismissal', async ({ page }) => {
  await seedCards(page, [note('Edit loop', 0, 0), note('Next note', 0, 160)])
  for (let i = 0; i < 3; i++) {
    const first = cardByText(page, 'Edit loop')
    await tapOn(page, first); await tapOn(page, first)
    const editor = page.getByTestId('note-editor')
    await expect(editor).toBeFocused()
    await fakeKeyboard(page, true)
    await page.keyboard.press('End'); await page.keyboard.type(` ${i}`)
    // Native text handles can finish outside the viewport after the keyboard
    // removes their original editor. The canvas never receives that pointerup.
    await editor.evaluate((el, id) => {
      const r = el.getBoundingClientRect()
      el.dispatchEvent(new PointerEvent('pointerdown', { pointerId: id, pointerType: 'touch', clientX: r.x + 10, clientY: r.y + 10, bubbles: true, cancelable: true }))
    }, 450 + i)
    await fakeKeyboard(page, false)
    await expect(editor).toHaveCount(0)
    await expect(page.getByTestId('canvas')).not.toHaveClass(/moving/)
    await page.evaluate((id) => window.dispatchEvent(new PointerEvent('pointerup', { pointerId: id, pointerType: 'touch' })), 450 + i)
    const next = cardByText(page, 'Next note')
    await tapOn(page, next)
    await expect(next).toHaveClass(/selected/)
    await page.getByTestId('selection-done').tap()
  }
  const p = await at(page, 0.8, 0.7), before = await camera(page)
  await touchDrag(page, p, { x: p.x - 45, y: p.y - 30 })
  expect((await camera(page)).tx).toBeLessThan(before.tx - 25)
  await pinch(page, p, 1.2)
  await waitForSync(page)
  await page.reload()
  await expect(cardByText(page, 'Edit loop 0 1 2')).toBeVisible()
})

for (const interruption of ['blur', 'lostpointercapture', 'pointercancel'] as const) {
  test(`canvas gestures recover after ${interruption}`, async ({ page }) => {
    await seedCards(page, [note('Still responds', 0, 0)])
    const p = await at(page, 0.8, 0.7)
    await page.getByTestId('canvas').evaluate((el, { p, interruption }) => {
      const event = { pointerId: 801, pointerType: 'touch', bubbles: true, cancelable: true, clientX: p.x, clientY: p.y }
      el.dispatchEvent(new PointerEvent('pointerdown', event))
      el.dispatchEvent(new PointerEvent('pointermove', { ...event, clientX: p.x - 40 }))
      if (interruption === 'blur') { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')) }
      else if (interruption === 'pointercancel') window.dispatchEvent(new PointerEvent('pointercancel', event))
      else el.dispatchEvent(new PointerEvent('lostpointercapture', event))
    }, { p, interruption })
    const card = cardByText(page, 'Still responds')
    await tapOn(page, card)
    await expect(card).toHaveClass(/selected/)
  })
}

test('double-tap, type, close the keyboard makes a note', async ({ page }) => {
  await touchAddNote(page, 'Squirrel spotted')
  await waitForSync(page)
  await page.reload()
  await expect(cardByText(page, 'Squirrel spotted')).toBeVisible()
})

test('zoomed right out, a double-tap still opens a note to type in', async ({ page }) => {
  await seedCards(page, [note('Far away', 0, 0)])
  await setCamera(page, { x: -400, y: -400, zoom: 0.2 })
  await expect(page.getByTestId('lod-layer')).toBeVisible()
  const p = await at(page, 0.6, 0.7)
  await tap(page, p)
  await page.waitForTimeout(60)
  await tap(page, p)
  await expect(page.getByTestId('note-editor')).toBeFocused()
  await page.keyboard.type('Close up')
  await closeKeyboard(page)
  await expect(cardByText(page, 'Close up')).toBeVisible()
})

test('a to-do edits with two taps, without a dock, and finishes when the keyboard closes', async ({ page }) => {
  await seedCards(page, [{ type: 'todo', x: 0, y: 0, w: 240, content: { title: 'Errands', items: [{ id: 'a', text: 'Vet', done: false }] } }])
  const card = cardByText(page, 'Errands')
  await tapOn(page, card.getByText('Errands'))
  await tapOn(page, card.getByText('Vet'))
  await expect(page.getByTestId('todo-item-input').first()).toBeVisible()
  await expect(page.getByTestId('todo-item-input').first()).toBeFocused()
  await expect(page.getByTestId('edit-dock')).toHaveCount(0)
  // The board's own controls still step away while typing.
  await expect(page.locator('.mobile-dock')).toBeHidden()
  await closeKeyboard(page)
  await expect(page.getByTestId('todo-item-input')).toHaveCount(0)
})

test('the Edit button in the selection bar opens the editor', async ({ page }) => {
  await seedCards(page, [note('Via the bar', 0, 0)])
  await tapOn(page, cardByText(page, 'Via the bar'))
  await page.getByTestId('edit-card').tap()
  await expect(page.getByTestId('note-editor')).toBeVisible()
})

test('task boxes tick from the rendered note and inside the editor', async ({ page }) => {
  await seedCards(page, [note('Kit\n\n- [ ] Ball\n- [ ] Rope', 0, 0)])
  const card = cardByText(page, 'Kit')
  await card.getByTestId('task-check').first().tap()
  await expect(card.getByTestId('task-check').first()).toBeChecked()
  await expect(page.getByTestId('note-editor')).toHaveCount(0)

  await tapOn(page, card)
  await tapOn(page, card)
  await expect(page.getByTestId('note-editor')).toBeVisible()
  // Lines away from the caret show their box; un-tick Ball in place.
  await expect(page.getByTestId('note-editor')).toContainText('Rope')
  await expect(page.locator('.cm-md-task').first()).toBeChecked()
  await page.locator('.cm-md-task').first().tap()
  await expect(page.locator('.cm-md-task').first()).not.toBeChecked()
  await expect(page.getByTestId('note-editor')).toBeVisible()
})

test('fields outside cards are 16px on touch, so iOS does not zoom into them', async ({ page }) => {
  await page.getByTestId('open-fetch').tap()
  expect(await fontSize(page, '[data-testid=fetch-input]')).toBeGreaterThanOrEqual(16)
  await page.keyboard.press('Escape')
  await page.getByTestId('toybox-button').tap()
  expect(await fontSize(page, '[data-testid=toybox-input]')).toBeGreaterThanOrEqual(16)
})

test('the caret lands on the word you tapped, even as the card glides in', async ({ page }) => {
  await seedCards(page, [note('Leave at eight Saturday morning sharp', 300, 400, { w: 260 })])
  await setCamera(page, { x: -20, y: -20, zoom: 0.6 })
  const card = cardByText(page, 'Saturday')
  await tapOn(page, card)
  const word = card.getByText('Leave at eight Saturday morning sharp')
  // Tap just inside "Saturday" (the 4th word). The first tap's re-render can replace the
  // paragraph mid-measure; a detached one measures all zeros, so read again until the
  // text is attached and laid out, with the word and its paragraph in one frame.
  type Spot = { range: { x: number; y: number }; box: { y: number } }
  let spot: Spot | null = null
  await expect.poll(async () => {
    spot = await word.evaluate((el): Spot | null => {
      const r = document.createRange()
      const text = el.firstChild!
      const i = text.textContent!.indexOf('Saturday')
      r.setStart(text, i + 2)
      r.setEnd(text, i + 3)
      const b = r.getBoundingClientRect(), e = el.getBoundingClientRect()
      if (!el.isConnected || !b.height) return null
      return { range: { x: b.x + b.width / 2, y: b.y + b.height / 2 }, box: { y: e.y } }
    })
    return spot
  }).not.toBeNull()
  const { range, box } = spot!
  expect(range.y).toBeGreaterThan(box.y)
  await tap(page, range)
  await expect(page.getByTestId('note-editor')).toBeFocused()
  await page.keyboard.type('Z')
  // Inside the tapped word (a fingertip is a few letters wide).
  await expect(page.getByTestId('note-editor')).toContainText(/S\w*Z\w*y morning/)
})

test('bolding a whole heading line keeps it a heading', async ({ page }) => {
  await seedCards(page, [note('# Hike plan\nBring water', 0, 0)])
  const card = cardByText(page, 'Hike plan')
  await tapOn(page, card)
  await tapOn(page, card, { x: 40, y: 18 })
  await expect(page.getByTestId('note-editor')).toBeFocused()
  await page.keyboard.press('ControlOrMeta+ArrowUp')
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+End')
  await page.getByTestId('dock-fmt-bold').tap()
  await closeKeyboard(page)
  await expect(cardByText(page, 'Hike plan').locator('.md-h1 strong')).toHaveText('Hike plan')
})

test('the edit dock nests and un-nests list items (phones have no Tab key)', async ({ page }) => {
  await seedCards(page, [note('- kibble\n- treats', 0, 0)])
  const card = cardByText(page, 'kibble')
  await tapOn(page, card)
  await tapOn(page, card.getByText('treats'))
  const editor = page.getByTestId('note-editor')
  await expect(editor).toBeVisible()
  // Indent and outdent sit in view, not scrolled off the end.
  const tools = (await page.locator('.edit-dock-tools').boundingBox())!
  for (const id of ['dock-fmt-outdent', 'dock-fmt-indent']) {
    const b = (await page.getByTestId(id).boundingBox())!
    expect(b.x + b.width).toBeLessThanOrEqual(tools.x + tools.width + 1)
  }
  await page.getByTestId('dock-fmt-indent').tap()
  await expect(editor.locator('.cm-md-li[style*="--li-depth: 2"]')).toHaveText('◦treats')
  await page.getByTestId('dock-fmt-outdent').tap()
  await expect(editor.locator('.cm-md-li[style*="--li-depth: 2"]')).toHaveCount(0)
})

test('a hardware keyboard can activate the phone formatting dock', async ({ page }) => {
  await page.getByTestId('dock-add').tap()
  await page.getByTestId('add-note').tap()
  const editor = page.getByTestId('note-editor')
  await expect(editor).toBeFocused()
  await page.keyboard.type('Walk the dog')
  await editor.press(`${MOD}+a`)
  await editor.press('Alt+F10')
  const bullets = page.getByTestId('edit-dock').getByRole('button', { name: 'Bulleted list' })
  await expect(bullets).toBeFocused()
  await bullets.press('Enter')
  await expect(editor).toBeFocused()
  await editor.press('Escape')
  await expect(cardByText(page, 'Walk the dog').locator('li')).toHaveText('Walk the dog')
})

test('a cancelled tap or a swipe over a format button preserves the note', async ({ page }) => {
  await page.getByTestId('dock-add').tap()
  await page.getByTestId('add-note').tap()
  const editor = page.getByTestId('note-editor')
  await expect(editor).toBeFocused()
  await page.keyboard.type('Leave this line alone')
  const bullets = page.getByTestId('dock-fmt-bullets')
  const box = (await bullets.boundingBox())!
  const point = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, pointerId: 7, pointerType: 'touch', isPrimary: true, button: 0 }
  await bullets.dispatchEvent('pointerdown', point)
  await bullets.dispatchEvent('pointercancel', point)
  await expect(editor.locator('.cm-line')).toHaveText('Leave this line alone')
  await bullets.dispatchEvent('pointerdown', point)
  await bullets.dispatchEvent('pointermove', { ...point, clientX: point.clientX + 40 })
  await bullets.dispatchEvent('pointerup', point)
  await expect(editor.locator('.cm-line')).toHaveText('Leave this line alone')
  await editor.press('Escape')
  await expect(cardByText(page, 'Leave this line alone').locator('li')).toHaveCount(0)
})
