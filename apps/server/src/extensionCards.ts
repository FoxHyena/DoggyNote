import type { ExtensionPermission } from '@doggynote/core'
import { isLiveBoard } from './access.ts'
import type { Env } from './env.ts'
import { extensionMay } from './extensions.ts'

/** An extension card that's on a board now, if its extension is running and may do this. */
export async function extensionCard(env: Env, id: string, permission: ExtensionPermission): Promise<{ boardId: string; name: string } | null> {
  const row = await env.DB.prepare("SELECT data FROM objects WHERE id=?1 AND kind='card'").bind(id).first<{ data: string }>()
  if (!row) return null
  const card = JSON.parse(row.data) as { type?: string; boardId?: string; deletedAt?: number | null; purged?: boolean; content?: { extension?: unknown } }
  if (card.type !== 'extension' || !card.boardId || card.deletedAt || card.purged || typeof card.content?.extension !== 'string') return null
  const extension = await extensionMay(env, card.content.extension, permission)
  return extension && await isLiveBoard(env.DB, card.boardId) ? { boardId: card.boardId, name: extension.name } : null
}

/** The same, if this person still wants its notifications. */
export async function followedCard(env: Env, id: string, userId: string) {
  const follows = await env.DB.prepare('SELECT 1 FROM extension_followers WHERE card_id=?1 AND user_id=?2').bind(id, userId).first()
  return follows ? extensionCard(env, id, 'notify') : null
}
