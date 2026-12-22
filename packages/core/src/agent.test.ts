import { z } from 'zod'
import { expect, it } from 'vitest'
import { agentObjectSchema, agentProposalSchema } from './agent.ts'
const note = { id: 'note-1', kind: 'card', type: 'note', boardId: 'board-1', x: 0, y: 0, w: 260, h: 80, z: 1, color: 'none', content: { md: '# Hello' }, createdAt: 1 }
it('exposes the proposal input as JSON Schema for MCP tool discovery', () => {
  expect(z.toJSONSchema(agentProposalSchema, { io: 'input' }).properties).toHaveProperty('operations')
})
it('accepts complete typed note, file and image objects', () => {
  expect(agentObjectSchema.safeParse(note).success).toBe(true)
  expect(agentObjectSchema.safeParse({ ...note, type: 'file', content: { assetId: 'existing-asset', name: 'notes.pdf', size: 1024, mime: 'application/pdf', status: 'ok' } }).success).toBe(true)
  expect(agentObjectSchema.safeParse({ ...note, type: 'image', content: { assetId: 'existing-asset', width: 600, height: 400, sizes: ['thumb', 'full'] } }).success).toBe(true)
})
it('rejects unknown metadata, malformed nested contents and unsafe link schemes', () => {
  expect(agentObjectSchema.safeParse({ ...note, owner_id: 'someone' }).success).toBe(false)
  expect(agentObjectSchema.safeParse({ ...note, content: { md: 'text', html: '<script>' } }).success).toBe(false)
  expect(agentObjectSchema.safeParse({ ...note, type: 'todo', content: { title: '', items: [{ id: 'task', text: 'bad', done: 'yes' }] } }).success).toBe(false)
  expect(agentObjectSchema.safeParse({ ...note, type: 'link', content: { url: 'javascript:alert(1)' } }).success).toBe(false)
  expect(agentObjectSchema.safeParse({ ...note, x: Infinity }).success).toBe(false)
  expect(agentObjectSchema.safeParse({ ...note, id: 'constructor' }).success).toBe(false)
  expect(agentObjectSchema.safeParse({ ...note, boardId: '__proto__' }).success).toBe(false)
  expect(agentObjectSchema.safeParse({ ...note, type: 'column', columnId: 'other-column', content: { title: 'Invalid nesting' } }).success).toBe(false)
})
it('requires revisions for replacements and caps atomic proposal size', () => {
  const base = { idempotencyKey: 'request-123', label: 'Organize the board' }
  expect(agentProposalSchema.safeParse({ ...base, operations: [{ action: 'replace', object: note }] }).success).toBe(false)
  expect(agentProposalSchema.safeParse({ ...base, operations: [{ action: 'replace', object: note, expectedRevision: 10 }] }).success).toBe(true)
  expect(agentProposalSchema.safeParse({ ...base, operations: Array.from({ length: 201 }, () => ({ action: 'create', object: note })) }).success).toBe(false)
})
it('accepts a table as columns and rows of cells, and refuses what is not one', () => {
  const table = { ...note, type: 'table', content: { title: 'Pack', columns: [{ name: 'Dog' }, { name: 'Status', type: 'select', options: [{ name: 'Healthy', color: 'sky' }] }], rows: [{ cells: [{ value: 'Rex', bold: true }, 'Healthy'] }, { color: 'gold', cells: ['Fido', null] }] } }
  expect(agentObjectSchema.safeParse(table).success).toBe(true)
  const bad = (content: unknown) => agentObjectSchema.safeParse({ ...table, content }).success
  expect(bad({ ...table.content, columns: [] })).toBe(false)
  expect(bad({ ...table.content, columns: Array.from({ length: 27 }, () => ({ name: 'x' })) })).toBe(false)
  expect(bad({ ...table.content, rows: Array.from({ length: 101 }, () => ({ cells: [] })) })).toBe(false)
  expect(bad({ ...table.content, rows: [{ cells: [{ value: 'x', italic: true }] }] })).toBe(false)
  expect(bad({ ...table.content, rows: [{ cells: [['nested']] }] })).toBe(false)
  expect(bad({ ...table.content, columns: [{ name: 'A', type: 'formula' }] })).toBe(false)
  expect(bad({ ...table.content, rows: [{ color: '#ff0000', cells: [] }] })).toBe(false)
  // The stored flat fields are not accepted from an agent.
  expect(agentObjectSchema.safeParse({ ...table, tr100001: { o: 1 } }).success).toBe(false)
})
it('round-trips to-do lists with done times and list options', () => {
  const todo = { ...note, type: 'todo', content: { title: 'Chores', sortDone: false, hideDone: true, items: [{ id: 'a', text: 'Walk', done: true, doneAt: 1_700_000_000_000 }, { id: 'b', text: 'Feed', done: false, doneAt: null }, { id: 'c', text: 'Old', done: true }] } }
  expect(agentObjectSchema.safeParse(todo).success).toBe(true)
  expect(agentObjectSchema.safeParse({ ...todo, content: { ...todo.content, items: [{ id: 'a', text: 'Walk', done: true, doneAt: 'yesterday' }] } }).success).toBe(false)
})

it('round-trips a board that folds done tasks away', () => {
  const board = { id: 'board-1', kind: 'board', parentId: 'home', title: 'House', icon: 'paw', color: 'gold', createdAt: 1 }
  expect(agentObjectSchema.safeParse(board).success).toBe(true)
  expect(agentObjectSchema.safeParse({ ...board, hideDone: true }).success).toBe(true)
  expect(agentObjectSchema.safeParse({ ...board, hideDone: 'yes' }).success).toBe(false)
})

it('takes movie cards that name their title, with or without fetched details', () => {
  const card = { id: 'film-1', kind: 'card', type: 'movie', boardId: 'board-1', x: 0, y: 0, w: 300, h: 162, z: 1, color: 'none', createdAt: 1 }
  expect(agentObjectSchema.safeParse({ ...card, content: { kind: 'movie', tmdbId: 157336, title: 'Interstellar', status: 'pending' } }).success).toBe(true)
  expect(agentObjectSchema.safeParse({ ...card, content: { kind: 'tv', title: 'Severance', imdbId: 'tt11280740', status: 'pending' } }).success).toBe(true)
  // A full card read back from a board (poster, details) can be replaced as is.
  const full = { kind: 'movie', tmdbId: 157336, title: 'Interstellar', year: 2014, assetId: 'poster-1', watched: true, watchedAt: 5, details: true, status: 'ok',
    info: { runtime: 169, genres: ['Drama'], overview: 'Space.', providers: { region: 'US', link: 'https://www.themoviedb.org/watch', stream: ['Paramount Plus'] }, fetchedAt: 4 } }
  expect(agentObjectSchema.safeParse({ ...card, content: full }).success).toBe(true)
  // No id to look it up by; a bad IMDb id; a script link; extra fields.
  for (const content of [{ kind: 'movie', title: 'Something good' }, { kind: 'movie', title: 'x', imdbId: 'nm0000190' }, { ...full, info: { ...full.info, providers: { region: 'US', link: 'javascript:alert(1)' } } }, { ...full, poster: 'https://example.com/p.jpg' }])
    expect(agentObjectSchema.safeParse({ ...card, content }).success).toBe(false)
})
it('accepts one-level area objects and rejects a nested area or conflicting column parent',()=>{
  const area={...note,type:'area',columnId:null,areaId:null,content:{title:'Project'}}
  expect(agentObjectSchema.safeParse(area).success).toBe(true)
  expect(agentObjectSchema.safeParse({...area,areaId:'other'}).success).toBe(false)
  expect(agentObjectSchema.safeParse({...area,columnId:'col'}).success).toBe(false)
  expect(agentObjectSchema.safeParse({...note,areaId:'area',x:24,y:72}).success).toBe(true)
})

it('accepts a convention board tile as read back from a board', () => {
  const tile = { id: 'tile-1', kind: 'card', type: 'board', boardId: 'board-1', x: 0, y: 0, w: 260, h: 170, z: 1, color: 'none', createdAt: 1 }
  const edition = { id: 'good-dog-2027', name: 'Good Dog 2027', startDate: '2027-02-24', endDate: '2027-02-28', venue: 'Pack Hall', officialUrl: 'https://example.org/' }
  expect(agentObjectSchema.safeParse({ ...tile, content: { boardId: 'con-1' } }).success).toBe(true)
  expect(agentObjectSchema.safeParse({ ...tile, content: { boardId: 'con-1', conventionUrl: 'https://cons.fyi/good-dog-2027', edition, checkedAt: 5 } }).success).toBe(true)
  expect(agentObjectSchema.safeParse({ ...tile, content: { boardId: 'con-1', conventionUrl: 'https://example.com/good-dog-2027' } }).success).toBe(false)
  expect(agentObjectSchema.safeParse({ ...tile, content: { boardId: 'con-1', edition: { ...edition, endDate: '2027-02-01' } } }).success).toBe(false)
})
