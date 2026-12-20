import { expect, type Page } from '@playwright/test'
import { boardOf, setCamera } from './touch.ts'

/** A convention board's tile on the open board. */
export const tile = (page: Page, text: string) => page.locator('[data-type=board]', { hasText: text })

/** Two convention boards and their tiles, side by side, written straight to the server. */
export async function seedConventions(page: Page, layout: 'row' | 'stack' = 'row') {
  const parent = boardOf(page), now = Date.now()
  const events = [
    { id: 'good-dog-2027', name: 'Good Dog 2027', startDate: '2027-02-24', endDate: '2027-02-28', venue: 'Pack Hall', officialUrl: 'https://example.org/' },
    { id: 'howl-con-2027', name: 'Howl Con 2027', startDate: '2027-06-05', endDate: '2027-06-06', venue: 'Den Centre', address: '1 Bark Street, Dogtown', canceled: true },
  ]
  const changes = events.flatMap((edition, i) => {
    const board = crypto.randomUUID(), card = crypto.randomUUID()
    return [
      { id: board, patch: { id: board, kind: 'board', parentId: parent, title: edition.name, icon: i ? 'star' : 'paw', color: i ? 'sky' : 'gold', createdAt: now } },
      { id: card, patch: { id: card, kind: 'card', type: 'board', boardId: parent, x: layout === 'row' ? 24 + i * 290 : 24, y: layout === 'row' ? 24 : 24 + i * 250, w: 260, h: 170, z: i + 1, color: 'none', columnId: null, order: 0, createdAt: now,
        content: { boardId: board, conventionUrl: `https://cons.fyi/${edition.id}`, edition, checkedAt: now } } },
    ]
  })
  expect((await page.request.post('/api/sync', { data: { changes } })).ok()).toBe(true)
  // Framed the same on every phone; the desktop leaves the board's own camera.
  if (layout === 'stack') await setCamera(page, { x: -50, y: -20, zoom: 1 })
  else await page.reload()
  await expect(tile(page, 'Howl Con 2027')).toContainText('Canceled')
}


/** Take the focus ring off whatever was last pressed, for a clean screenshot. */
export const blur = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
