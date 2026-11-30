import { conventionContent, conventionId, readEdition, type Card, type ConventionEdition } from '@doggynote/core'
import { api } from './api.ts'
import * as doc from './doc.ts'

export const searchConventions = (q: string, signal: AbortSignal) =>
  api<{ enabled: boolean; checkedAt?: number; results: ConventionEdition[] }>(`/api/conventions?q=${encodeURIComponent(q)}`, { signal })

const pending = new Map<string, Promise<boolean>>()
export function refreshConvention(id: string): Promise<boolean> {
  const card = doc.getCard(id) as Card<'link'> | undefined
  if (card?.type !== 'link' || doc.isReadOnly() || !doc.canWriteObject(card)) return Promise.resolve(false)
  const edition = conventionId(card.content.url)
  if (!edition) return Promise.resolve(false)
  const key = id + '/' + edition
  const current = pending.get(key)
  if (current) return current
  const work = api<{ event: unknown; checkedAt?: number }>(`/api/conventions/${edition}`).then(response => {
    const event = readEdition(response.event)
    const next = doc.getCard(id) as Card<'link'> | undefined
    if (!event || event.id !== edition || next?.type !== 'link' || next.deletedAt || next.purged ||
        !doc.canWriteObject(next) || conventionId(next.content.url) !== edition) return false
    doc.silent({ [id]: { content: { ...next.content, ...conventionContent(edition, event, response.checkedAt ?? Date.now()) } } as Partial<Card> })
    return true
  }).finally(() => pending.delete(key))
  pending.set(key, work)
  return work
}
