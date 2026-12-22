import { beforeEach, expect, it, vi } from 'vitest'
import { noteDocument, type Card, type Obj } from '@doggynote/core'
import * as doc from './doc.ts'

const stored = vi.hoisted(() => ({ objects: new Map<string, unknown>(), outbox: new Map<string, unknown>() }))
vi.mock('./idb.ts', () => ({ getAll: async (store: 'objects' | 'outbox') => new Map(stored[store]), put: async () => {}, putMany: async () => {}, putDocument: async () => {}, clearAll: async () => {} }))
vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })

// The server refuses `noteRestore` without `purged: false` and the note's text. One
// refused change holds up everything queued behind it, on every board.
const board = { id: 'b', kind: 'board', parentId: null, title: 'QA', icon: 'paw', color: 'none', createdAt: 1 } as Obj
const note = { id: 'n', kind: 'card', type: 'note', boardId: 'b', x: 0, y: 0, w: 260, h: 60, z: 1, color: 'none', createdAt: 1, content: { md: 'Walkies' } } as unknown as Card
const queued = () => doc.pendingOutbox().find((change) => change.id === 'n')?.patch as Record<string, unknown> | undefined

const open = async (objects: Obj[], outbox: [string, unknown][] = []) => {
  // The document keeps and changes the objects it is given: hand it copies, so each test starts from the same note.
  stored.objects = new Map(objects.map((o) => [o.id, structuredClone(o)]))
  stored.outbox = new Map(outbox)
  await doc.load({ persist: true, readOnly: false })
}

beforeEach(async () => {
  await doc.resetLocal()
  doc.setWriteGuard(() => true)
  await open([board])
})

it('undone and redone while its creation is being saved: nothing is left to restore', () => {
  doc.commit([doc.createChange(note)])
  const sent = structuredClone(doc.pendingOutbox())
  doc.undo()
  doc.redo()
  expect(queued()).toHaveProperty('noteRestore', true)
  doc.ackOutbox(sent)
  expect(queued()).toBeUndefined()
})

it('redone while its undo is being saved: the restore keeps the text the server needs', () => {
  doc.commit([doc.createChange(note)])
  doc.undo()
  const sent = structuredClone(doc.pendingOutbox())
  expect(sent[0]!.patch).toHaveProperty('purged', true)
  doc.redo()
  doc.ackOutbox(sent)
  expect(queued()).toMatchObject({ purged: false, noteRestore: true, noteUpdate: expect.any(String) })
})

it('a queue stuck by an earlier version is repaired when the app opens', async () => {
  await open([board, note, { ...note, id: 'm' }], [['n', { noteRestore: true, h: 63 }], ['m', { purged: false, noteRestore: true }]])
  expect(queued()).toEqual({ h: 63 })
  expect(doc.pendingOutbox().find((change) => change.id === 'm')?.patch).toMatchObject({ purged: false, noteRestore: true, noteUpdate: expect.any(String) })
})

it("redone before the server's deleted copy arrives: the note keeps its text and can still be edited", () => {
  doc.commit([doc.createChange(note)])
  doc.undo()
  const sent = structuredClone(doc.pendingOutbox())
  doc.redo()
  doc.ackOutbox(sent)
  // A deleted note comes back without its shared text, and with whatever words the server had last.
  doc.receiveRemote([{ ...note, content: { md: 'Older words' }, purged: true } as unknown as Obj])
  expect(doc.getCard('n')).toMatchObject({ purged: false, content: { md: 'Walkies' }, noteState: expect.any(String) })
  expect(doc.canWriteObject(doc.get('n'))).toBe(true)
})

it("redone after the server's deleted copy arrived: the note can be edited without waiting for the server", () => {
  doc.commit([doc.createChange(note)])
  doc.undo()
  doc.ackOutbox(structuredClone(doc.pendingOutbox()))
  doc.receiveRemote([{ ...note, content: { md: 'Older words' }, purged: true } as unknown as Obj])
  doc.redo()
  expect(doc.getCard('n')).toMatchObject({ purged: false, content: { md: 'Walkies' }, noteState: expect.any(String) })
  expect(doc.canWriteObject(doc.get('n'))).toBe(true)
  // The server owns noteState and refuses a change that carries it.
  expect(queued()).not.toHaveProperty('noteState')
})

it('a restore queued by an earlier version, whose note lost its shared text, keeps the queued words', async () => {
  doc.commit([doc.createChange(note)])
  doc.undo()
  doc.ackOutbox(structuredClone(doc.pendingOutbox()))
  doc.redo()
  const restore = structuredClone(queued())
  await doc.resetLocal()
  await open([board, { ...note, purged: false } as Obj], [['n', restore]])
  doc.receiveRemote([{ ...note, content: { md: 'Older words' }, purged: true } as unknown as Obj])
  expect(doc.getCard('n')).toMatchObject({ purged: false, content: { md: 'Walkies' } })
  // Typing adds to the queued words instead of replacing them.
  doc.noteDoc('n').getText('markdown').insert(7, ' at noon')
  expect(noteDocument(queued()!.noteUpdate as string).getText('markdown').toString()).toBe('Walkies at noon')
})
