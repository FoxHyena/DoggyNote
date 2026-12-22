import { pullAllObjects } from './helpers.ts'
import { postSync } from './helpers.ts'
import { waitForSync } from './helpers.ts'
import { expect, test, type Page } from '@playwright/test'
import { MOD, at, cardByText, clickEmpty, freshBoard } from './helpers.ts'
import { seedCards } from './touch.ts'

test.beforeEach(async ({ page }) => {
  await freshBoard(page)
})

const boardOf = (page: Page) => decodeURIComponent(page.url().split('#/b/')[1])

/** The markdown the server holds for the note on this board containing `text`. */
async function serverMarkdown(page: Page, text: string): Promise<string> {
  await waitForSync(page)
  const { objects } = (await pullAllObjects(page.request)) as {
    objects: { boardId?: string; type?: string; content?: { md?: string } }[]
  }
  const note = objects.find((o) => o.boardId === boardOf(page) && o.type === 'note' && o.content?.md?.includes(text))
  return note?.content?.md ?? ''
}

/** Markdown of this board's note containing `text`, from the device's store (edits are checkpointed while typing). */
async function localMarkdown(page: Page, text: string): Promise<string> {
  const board = boardOf(page)
  return page.evaluate(({ board, text }) => new Promise<string>((resolve) => {
    const request = indexedDB.open('doggynote')
    request.onsuccess = () => {
      const query = request.result.transaction('objects', 'readonly').objectStore('objects').getAll()
      query.onsuccess = () => resolve(query.result.find((o) => o.boardId === board && o.type === 'note' && !o.purged && o.content?.md?.includes(text))?.content.md ?? '')
    }
  }), { board, text })
}

async function typeNote(page: Page, lines: string[], fx = 0.45, fy = 0.45) {
  const p = await at(page, fx, fy)
  await page.mouse.dblclick(p.x, p.y)
  await expect(page.getByTestId('note-editor')).toBeVisible()
  for (let i = 0; i < lines.length; i++) {
    await page.keyboard.type(lines[i])
    if (i < lines.length - 1) await page.keyboard.press('Enter')
  }
}

test('notes are stored as the markdown you typed and rendered formatted', async ({ page }) => {
  // Enter after a task continues the list with "- [ ] " by itself.
  await typeNote(page, ['# Walkies', '- [ ] leash', 'ball'])
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter') // empty item ends the list
  await page.keyboard.type('**good** dog')
  await page.keyboard.press('Escape')

  const note = cardByText(page, 'Walkies')
  await expect(note.locator('.md-h1')).toHaveText('Walkies')
  await expect(note.locator('li.task')).toHaveCount(2)
  await expect(note.locator('strong')).toHaveText('good')

  const md = await serverMarkdown(page, 'Walkies')
  expect(md).toContain('# Walkies')
  expect(md).toContain('- [ ] leash')
  expect(md).toContain('- [ ] ball')
  expect(md).toContain('**good** dog')
})

test('live preview shows markers only for the syntax under the caret', async ({ page }) => {
  await typeNote(page, ['# Heading here', 'some **bold** text'])
  const editor = page.getByTestId('note-editor')
  const line = (n: number) => editor.locator('.cm-line').nth(n)
  // The caret ends line 2, clear of the bold word: the line reads formatted.
  await expect(editor.locator('.cm-md-h1')).toHaveText('Heading here')
  await expect(line(1)).toHaveText('some bold text')
  await expect(editor.locator('.cm-md-strong')).toHaveText('bold')
  await expect(editor.locator('.cm-md-mark')).toHaveCount(0)
  // Step back onto the bold word: its markers show, faded, ready to edit.
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft')
  await expect(line(1)).toHaveText('some **bold** text')
  await expect(editor.locator('.cm-md-mark').first()).toBeVisible()
  // On the heading line, "# " shows only once the caret reaches the start of the text.
  await page.keyboard.press('ArrowUp')
  await expect(editor.locator('.cm-md-h1')).toHaveText('Heading here')
  await page.keyboard.press('Home')
  await expect(editor.locator('.cm-md-h1')).toHaveText('# Heading here')
  // Backspace there turns the heading back into a paragraph.
  await page.keyboard.press('Backspace')
  await expect(editor.locator('.cm-md-h1')).toHaveCount(0)
  await expect(line(0)).toHaveText('Heading here')
})

test('bullets and task boxes stay drawn on the line being typed', async ({ page }) => {
  await typeNote(page, ['- walk', 'feed', ''])
  const editor = page.getByTestId('note-editor')
  await page.keyboard.type('[ ] brush')
  await expect(editor.locator('.cm-md-bullet')).toHaveCount(2)
  await expect(editor.locator('.cm-md-task')).toHaveCount(1)
  await expect(editor.locator('.cm-line').nth(1)).toHaveText('•feed')
})

test('Tab nests list items and Shift-Tab brings them back', async ({ page }) => {
  await typeNote(page, ['Walk plan', '- park', 'river'])
  const editor = page.getByTestId('note-editor')
  await page.keyboard.press('Tab')
  await expect(editor).toBeFocused()
  await page.keyboard.press('Enter')
  await page.keyboard.type('bridge')
  await expect.poll(() => localMarkdown(page, 'Walk plan')).toBe('Walk plan\n- park\n  - river\n  - bridge')
  await page.keyboard.press('Shift+Tab')
  await expect.poll(() => localMarkdown(page, 'Walk plan')).toBe('Walk plan\n- park\n  - river\n- bridge')
  // A first sub-item has nothing above it to nest under: Tab leaves it be.
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Tab')
  await page.waitForTimeout(700)
  expect(await localMarkdown(page, 'Walk plan')).toBe('Walk plan\n- park\n  - river\n- bridge')
  await page.keyboard.press('Escape')
  const note = cardByText(page, 'Walk plan')
  await expect(note.locator('li li')).toHaveText('river')
  // Nested items sit one step right of their parent, as in the editor.
  // A sync acknowledgement can replace the static tree between measurements.
  await expect.poll(() => note.evaluate((element) => {
    const parent = [...element.querySelectorAll('li > p')].find((p) => p.textContent === 'park')?.getBoundingClientRect()
    const child = [...element.querySelectorAll('li li')].find((li) => li.textContent === 'river')?.getBoundingClientRect()
    return parent?.width && child?.width ? child.x - parent.x : 0
  })).toBeGreaterThan(10)
})

test('Backspace at the start of a list item outdents it, then makes it a line of its own', async ({ page }) => {
  await typeNote(page, ['Plan', '- snacks', 'drinks'])
  for (let i = 0; i < 'drinks'.length; i++) await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Tab')
  await expect.poll(() => localMarkdown(page, 'Plan')).toBe('Plan\n- snacks\n  - drinks')
  await page.keyboard.press('Backspace')
  await expect.poll(() => localMarkdown(page, 'Plan')).toBe('Plan\n- snacks\n- drinks')
  await page.keyboard.press('Backspace')
  await expect.poll(() => localMarkdown(page, 'Plan')).toBe('Plan\n- snacks\n\ndrinks')
  // Typing carries on where the bullet was.
  await page.keyboard.type('!')
  await expect.poll(() => localMarkdown(page, 'Plan')).toBe('Plan\n- snacks\n\n!drinks')
})

test('Tab renumbers ordered lists, and outside a list it keeps the caret in the note', async ({ page }) => {
  await typeNote(page, ['1. wake', 'walk', 'breakfast'])
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Tab')
  await expect.poll(() => localMarkdown(page, 'wake')).toBe('1. wake\n   1. walk\n2. breakfast')
  await page.keyboard.press('Escape')

  await typeNote(page, ['just words'], 0.7, 0.7)
  await page.keyboard.press('Tab')
  await expect(page.getByTestId('note-editor')).toBeFocused()
  await page.keyboard.type('!')
  await page.keyboard.press('Escape')
  await expect(cardByText(page, 'just words!')).toBeVisible()
})

test('the format bar indents and outdents list items', async ({ page }) => {
  await typeNote(page, ['- treats', 'toys'])
  await page.getByTestId('fmt-indent').click()
  await expect.poll(() => localMarkdown(page, 'treats')).toBe('- treats\n  - toys')
  await page.getByTestId('fmt-outdent').click()
  await expect.poll(() => localMarkdown(page, 'treats')).toBe('- treats\n- toys')
})

test('ticking a task in the rendered note edits its markdown, undoably', async ({ page }) => {
  await typeNote(page, ['Chores', '- [ ] fetch ball', 'brush fur'])
  await page.keyboard.press('Escape')
  const note = cardByText(page, 'Chores')
  await note.getByTestId('task-check').first().check()
  await expect(note.locator('li.task.done')).toHaveText('fetch ball')
  await expect.poll(() => serverMarkdown(page, 'Chores')).toContain('- [x] fetch ball')

  await clickEmpty(page)
  await page.keyboard.press(`${MOD}+z`)
  await expect(note.locator('li.task.done')).toHaveCount(0)

  // And it survives a reload.
  await note.getByTestId('task-check').nth(1).check()
  await waitForSync(page)
  await page.reload()
  await expect(cardByText(page, 'Chores').locator('li.task.done')).toHaveText('brush fur')
})

test('a ticked task stays readable (4.5:1) on plain and coloured notes, in both themes', async ({ page }) => {
  await seedCards(page, [
    { type: 'note', x: 0, y: 0, w: 260, content: { md: 'Plain\n- [x] Charge the speaker' } },
    ...['gold', 'collar', 'sky'].map((color, i) => ({ type: 'note' as const, x: 280 * (i + 1), y: 0, w: 260, color, content: { md: `${color} note\n- [x] Charge the speaker` } })),
  ])
  await expect(page.locator('li.task.done')).toHaveCount(4)
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme)
    // A note that redraws while it is measured hands back removed elements, which have no colours. Measure again.
    await expect(async () => {
      const ratios = await page.locator('li.task.done > p').evaluateAll((els) => els.map((p) => {
        const rgb = (c: string) => c.match(/[\d.]+/g)!.map(Number)
        const lum = (c: number[]) => {
          const [r, g, b] = c.slice(0, 3).map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
          return 0.2126 * r + 0.7152 * g + 0.0722 * b
        }
        const card = p.closest('.card')!
        let opacity = 1
        for (let e: Element | null = p; e && e !== card; e = e.parentElement) opacity *= Number(getComputedStyle(e).opacity)
        const fg = rgb(getComputedStyle(p).color)
        const bg = rgb(getComputedStyle(card).backgroundColor)
        const a = opacity * (fg[3] ?? 1)
        const [hi, lo] = [lum(fg.map((v, i) => v * a + bg[i] * (1 - a))), lum(bg)].sort((x, y) => y - x)
        return (hi + 0.05) / (lo + 0.05)
      }))
      expect(ratios).toHaveLength(4)
      for (const r of ratios) expect(r, theme).toBeGreaterThanOrEqual(4.5)
    }).toPass({ timeout: 5000 })
  }
})

test('ticked and open task boxes sit on their text line, reading and editing', async ({ page }) => {
  await seedCards(page, [{ type: 'note', x: 0, y: 0, w: 280, content: { md: 'Walkies\n- leash\n- [ ] Text Fido the time\n- [x] Charge the speaker' } }])
  const note = cardByText(page, 'Walkies')
  // How far each box's centre sits from the centre of the text beside it.
  const offsets = (box: string) => note.evaluate((n, box) => [...n.querySelectorAll(box)].map((b) => {
    const r = b.getBoundingClientRect()
    const text = document.createTreeWalker(b.closest('li, .cm-line')!, NodeFilter.SHOW_TEXT).nextNode()!
    const range = document.createRange()
    range.selectNodeContents(text)
    const t = range.getClientRects()[0]
    return r.top + r.height / 2 - (t.top + t.height / 2)
  }), box)
  for (const [box, open] of [['.task-check', () => {}], ['.cm-md-task', () => note.locator('.rich p', { hasText: 'Walkies' }).dblclick()]] as const) {
    await open()
    await expect(note.locator(box)).toHaveCount(2)
    const [unticked, ticked] = await offsets(box)
    expect(Math.abs(unticked)).toBeLessThan(1.5)
    expect(Math.abs(ticked - unticked)).toBeLessThan(0.5)
  }
})

test('format bar inserts markdown', async ({ page }) => {
  await typeNote(page, ['make me a task'])
  await page.locator('.fmt-task').click()
  await page.keyboard.press('End')
  await page.keyboard.press('Escape')
  await expect(cardByText(page, 'make me a task').locator('li.task')).toHaveCount(1)
  expect(await serverMarkdown(page, 'make me a task')).toBe('- [ ] make me a task')
})

test('raw HTML and javascript links in notes stay inert', async ({ page }) => {
  await typeNote(page, ['<img src=x onerror="window.__pwned=1"> [click](javascript:alert(1)) <b>bold?</b>'])
  await page.keyboard.press('Escape')
  const note = cardByText(page, 'click')
  await expect(note).toBeVisible()
  await expect(note.locator('img')).toHaveCount(0)
  await expect(note.locator('b')).toHaveCount(0)
  await expect(note.locator('a[href^="javascript"]')).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined()
})

test('old-format notes still show, and get converted to markdown', async ({ page }) => {
  const id = crypto.randomUUID()
  const legacy = {
    id,
    kind: 'card',
    type: 'note',
    boardId: boardOf(page),
    x: 0,
    y: 0,
    w: 260,
    h: 80,
    z: 1,
    color: 'none',
    columnId: null,
    order: 0,
    createdAt: Date.now(),
    content: {
      doc: {
        type: 'doc',
        content: [
          { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Legacy pup' }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'still ' }, { type: 'text', text: 'here', marks: [{ type: 'strong' }] }] },
        ],
      },
    },
  }
  expect((await postSync(page.request, { data: { changes: [{ id, patch: legacy }] } })).ok()).toBe(true)
  await page.reload()
  await expect(page.getByTestId('canvas')).toBeVisible()
  // The pull can take several pages on a busy server; re-fit until the card has arrived.
  const note = cardByText(page, 'Legacy pup')
  await expect(async () => {
    await page.getByTestId('canvas').press(`${MOD}+1`)
    await expect(note.locator('.md-h2')).toHaveText('Legacy pup', { timeout: 1000 })
  }).toPass({ timeout: 15_000 })
  await expect(note.locator('strong')).toHaveText('here')
  await expect.poll(() => serverMarkdown(page, 'Legacy pup'), { timeout: 15_000 }).toBe('## Legacy pup\n\nstill **here**')
})

test('quotes keep the card ink in the reader and editor on custom blue', async ({ page }) => {
  await seedCards(page, [{ type: 'note', x: 0, y: 0, color: '#285ef6', content: { md: '> A visible quote' } }])
  const quote = page.locator('.rich blockquote')
  await expect(quote).toHaveCSS('color', 'rgb(255, 255, 255)')
  await expect(quote).toHaveCSS('border-left-color', 'rgb(255, 255, 255)')
  await quote.dblclick()
  const line = page.locator('.cm-md-quote').first()
  await expect(line).toHaveCSS('color', 'rgb(255, 255, 255)')
  await expect(line).toHaveCSS('opacity', '1')
})

test('a published quote keeps readable text and a visible rule on every card tint', async ({ page, browser }) => {
  const fills = ['none', 'gold', 'collar', 'ball', 'sky', 'lilac', 'peach', '#777777', '#285EF6']
  await seedCards(page, fills.map((color, i) => ({
    type: 'note', x: (i % 3) * 220, y: Math.floor(i / 3) * 120, w: 196, color,
    content: { md: `> Quote on ${color}` },
  })))
  const boardId = boardOf(page)
  const share = await page.request.post('/api/shares', { data: { boardId, permission: 'view' } })
  expect(share.ok()).toBe(true)
  const viewer = await browser.newPage({ baseURL: new URL(page.url()).origin })
  try {
    await viewer.goto(`/s/${(await share.json()).share.token}`)
    const quotes = viewer.locator('.rich blockquote')
    await expect(quotes).toHaveCount(fills.length)
    for (const theme of ['dark', 'light']) {
      await viewer.evaluate(mode => { document.documentElement.dataset.theme = mode }, theme)
      const ratios = await quotes.evaluateAll(elements => elements.map(quote => {
        const card = quote.closest('.card')!
        const rgb = (color: string) => color.match(/[\d.]+/g)!.map(Number)
        const bg = rgb(getComputedStyle(card).backgroundColor)
        const luminance = (color: number[]) => color.slice(0, 3).reduce((sum, v, i) => {
          const s = v / 255
          return sum + [0.2126, 0.7152, 0.0722][i]! * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4)
        }, 0)
        const ratio = (element: Element, color: string) => {
          const fg = rgb(color)
          let alpha = fg[3] ?? 1
          for (let node: Element | null = element; node && node !== card; node = node.parentElement) alpha *= Number(getComputedStyle(node).opacity)
          const ink = luminance(fg.map((v, i) => v * alpha + bg[i]! * (1 - alpha)))
          const fill = luminance(bg)
          return (Math.max(ink, fill) + 0.05) / (Math.min(ink, fill) + 0.05)
        }
        const text = quote.querySelector('p') ?? quote
        return [ratio(text, getComputedStyle(text).color), ratio(quote, getComputedStyle(quote).borderLeftColor)]
      }))
      for (const [text, rule] of ratios) {
        expect(text, theme).toBeGreaterThanOrEqual(4.5)
        expect(rule, theme).toBeGreaterThanOrEqual(3)
      }
    }
  } finally { await viewer.close() }
})

test('a note opened on a slow device still shows its task boxes', async ({ page }) => {
  await seedCards(page, [{ type: 'note', x: 0, y: 0, w: 260, content: { md: 'Kit\n\n- [ ] Ball\n- [ ] Rope' } }])
  // The editor reads a note in short slices. A fast clock makes its first slice run out before it starts.
  await page.evaluate(() => {
    const now = Date.now
    let extra = 0
    Date.now = () => now() + (extra += 200)
  })
  await cardByText(page, 'Kit').dblclick({ position: { x: 30, y: 16 } })
  await expect(page.getByTestId('note-editor')).toBeVisible()
  await expect(page.locator('.cm-md-task')).toHaveCount(2)
})
