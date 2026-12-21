import { expect, it } from 'vitest'
import { boardConvention, conventionBoardContent, conventionId, editionTitle, readEdition, smartUrl } from './smartCard.ts'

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

it('keeps a convention board’s cons.fyi page and last details on its tile', () => {
  const event = { id: 'good-dog-2027', name: 'Good Dog 2027', startDate: '2027-02-24', endDate: '2027-02-28', venue: 'Pack Hall' }
  const content = conventionBoardContent('board-1', 'good-dog-2027', event, 123)
  expect(content).toEqual({ boardId: 'board-1', conventionUrl: 'https://cons.fyi/good-dog-2027', edition: event, checkedAt: 123 })
  expect(boardConvention(content)).toEqual({ id: 'good-dog-2027', url: 'https://cons.fyi/good-dog-2027', edition: event, checkedAt: 123 })
  // Not looked up yet: the id stands in for the name.
  expect(conventionBoardContent('board-1', 'good-dog-2027')).toEqual({ boardId: 'board-1', conventionUrl: 'https://cons.fyi/good-dog-2027' })
  expect(editionTitle('good-dog-2027')).toBe('good dog 2027')
  expect(editionTitle('good-dog-2027', event)).toBe('Good Dog 2027')
})

it('reads synced convention tiles defensively', () => {
  // Plain board tiles, and anything malformed, are not conventions.
  for (const content of [undefined, null, 'x', { boardId: 'b' }, { boardId: 'b', conventionUrl: 42 }, { boardId: 'b', conventionUrl: 'https://example.com/good-dog' }]) {
    expect(boardConvention(content)).toBeNull()
  }
  // A snapshot for another edition, or a broken one, is dropped along with its date.
  const other = { id: 'other-con', name: 'Other', startDate: '2027-01-01', endDate: '2027-01-02' }
  expect(boardConvention({ boardId: 'b', conventionUrl: 'https://cons.fyi/good-dog-2027', edition: other, checkedAt: 5 }))
    .toEqual({ id: 'good-dog-2027', url: 'https://cons.fyi/good-dog-2027', edition: null })
  expect(boardConvention({ boardId: 'b', conventionUrl: 'https://cons.fyi/good-dog-2027', edition: { id: 'good-dog-2027' }, checkedAt: 'soon' }))
    .toEqual({ id: 'good-dog-2027', url: 'https://cons.fyi/good-dog-2027', edition: null })
})
