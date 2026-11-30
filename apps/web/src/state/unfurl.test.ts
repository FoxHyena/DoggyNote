import { expect, it, vi } from 'vitest'
import { unfurl } from './unfurl.ts'
import { api } from './api.ts'
import { getCard, silent } from './doc.ts'
import type { Card } from '@doggynote/core'

vi.mock('./api.ts', () => ({ api: vi.fn() }))
vi.mock('./doc.ts', () => ({ getCard: vi.fn(), canWriteObject: () => true, silent: vi.fn() }))

it('a delayed preview cannot replace a new link or convention on the same card', async () => {
  const card: Card<'link'> = { id: 'link', type: 'link', kind: 'card', boardId: 'b', createdAt: 0,
    x: 0, y: 0, w: 200, h: 80, z: 1, color: 'none', content: { url: 'https://example.org/first' } }
  vi.mocked(getCard).mockReturnValue(card)
  let finish!: (meta: { title: string }) => void
  vi.mocked(api).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce({ title: 'Second page' })
  const first = unfurl(card.id)
  card.content = { url: 'https://example.org/second' }
  await unfurl(card.id)
  expect(silent).toHaveBeenCalledExactlyOnceWith({ link: { content: { url: card.content.url, title: 'Second page', status: 'ok' } } })
  card.content = { url: 'https://cons.fyi/sample-2026', title: 'Sample 2026', status: 'ok' }
  finish({ title: 'First page' })
  await first
  expect(silent).toHaveBeenCalledTimes(1)
})
