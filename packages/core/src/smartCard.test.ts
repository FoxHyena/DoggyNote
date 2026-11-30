import { expect, it } from 'vitest'
import { conventionId, readEdition, smartUrl } from './smartCard.ts'

it('gives paste and capture the same initial movie or convention card', () => {
  expect(smartUrl('https://www.imdb.com/title/tt0816692/')).toEqual({
    type: 'movie', content: { kind: 'movie', title: '', imdbId: 'tt0816692', status: 'pending' },
  })
  expect(smartUrl('https://cons.fyi/good-dog-2027/?utm_source=chat')).toEqual({
    type: 'link', content: { url: 'https://cons.fyi/good-dog-2027', siteName: 'cons.fyi', title: 'good dog 2027', status: 'ok' },
  })
  for (const url of ['https://cons.fyi/', 'https://cons.fyi/settings', 'https://cons.fyi.example/good-dog-2027', 'https://example.com']) {
    expect(smartUrl(url)).toBeNull()
    expect(conventionId(url)).toBeNull()
  }
})

it('preserves inclusive dates, online venues and cancellations in the saved snapshot', () => {
  const event = { id: 'good-dog-2024', name: 'Good Dog', startDate: '2024-02-29', endDate: '2024-02-29', venue: 'Online', canceled: true }
  expect(readEdition({ ...event, url: 'https://example.org/', raw: 'extra data' })).toEqual({ ...event, officialUrl: 'https://example.org/' })
  expect(readEdition({ ...event, endDate: '2024-02-28' })).toBeNull()
  expect(readEdition({ ...event, endDate: '2024-02-31' })).toBeNull()
})
