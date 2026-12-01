import type { Profile } from '@doggynote/core'
import type { Access } from './access.ts'

export async function commentProfiles(db: D1Database, comments: { kind?: string; authorId?: unknown; purged?: unknown }[]): Promise<Profile[]> {
  const ids = [...new Set(comments.filter(o => o.kind === 'comment' && !o.purged && typeof o.authorId === 'string').map(o => o.authorId as string))]
  const profiles: Profile[] = []
  for (let at = 0; at < ids.length; at += 90) {
    const chunk = ids.slice(at, at + 90)
    const { results } = await db.prepare(`SELECT id,username,display_name FROM users WHERE id IN (${chunk.map((_, i) => `?${i + 1}`).join(',')})`)
      .bind(...chunk).all<{ id: string; username: string; display_name: string | null }>()
    profiles.push(...results.map(r => ({ id: r.id, username: r.username, displayName: r.display_name })))
  }
  return profiles
}

/** Resolve authors only from boards and private rows visible to this account. */
export async function readableCommentProfiles(db: D1Database, access: Access, userId: string): Promise<Profile[]> {
  const boardIds = [...access.boards.keys()].filter(access.canRead)
  boardIds.push(`toybox:${userId}`)
  const { results } = await db.prepare(`SELECT id,username,display_name AS displayName FROM users WHERE id IN (
    SELECT json_extract(data,'$.authorId') FROM objects
    WHERE board_id IN (SELECT value FROM json_each(?1))
      AND kind='comment' AND COALESCE(json_extract(data,'$.purged'),0)=0
      AND (owner_id IS NULL OR owner_id=?2)
  )`).bind(JSON.stringify(boardIds), userId).all<Profile>()
  return results
}
