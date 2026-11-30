// To-do list rules: ticking stamps the time, done tasks sink below open ones,
// and a short "done today" label says when. Pure, so the server and tests share it.

import type { TodoItem } from './model.ts'

/** Tick or untick one task, stamping when it was done. */
export function toggleItem(items: TodoItem[], id: string, now: number): TodoItem[] {
  return items.map((i) => (i.id === id ? { ...i, done: !i.done, doneAt: i.done ? null : now } : i))
}

/**
 * Open tasks first, then done ones, each keeping its order. A task ticked from
 * the open section lands at the top of the done section; one unticked from the
 * done section lands at the end of the open ones.
 */
export function settleItems(items: TodoItem[]): TodoItem[] {
  return [...items.filter((i) => !i.done), ...items.filter((i) => i.done)]
}

export const sameOrder = (a: TodoItem[], b: TodoItem[]) => a.length === b.length && a.every((i, n) => i.id === b[n].id)

export const clearDone = (items: TodoItem[]) => items.filter((i) => !i.done)

const DAY = 86_400_000
const startOfDay = (t: number) => {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** "today", "yesterday", "Oct 20", or "Oct 20, 2025" from another year. */
export function doneLabel(doneAt: number, now: number, locale?: string): string {
  const days = Math.round((startOfDay(now) - startOfDay(doneAt)) / DAY)
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  const sameYear = new Date(doneAt).getFullYear() === new Date(now).getFullYear()
  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) }).format(doneAt)
}

export type TaskPlan = { scheduled?: string; due?: string; flagged?: boolean }
export const TASK_FIELD = /^task(?:Scheduled|Due|Flag)_([a-zA-Z0-9_:-]{1,64})$/
export const taskField = (id: string, field: keyof TaskPlan) =>
  `task${({ scheduled: 'Scheduled', due: 'Due', flagged: 'Flag' })[field]}_${id}`

export function calendarDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function taskPlan(card: object, id: string): TaskPlan {
  const fields = card as Record<string, unknown>
  const due = fields[taskField(id, 'due')], scheduled = fields[taskField(id, 'scheduled')]
  return { ...(calendarDay(due) && { due }), ...(calendarDay(scheduled) && { scheduled }), ...(fields[taskField(id, 'flagged')] === true && { flagged: true }) }
}

/** Null patches remove a deleted row's fields and carry their previous values through Undo. */
export function removedTaskFields(card: object, kept: readonly Pick<TodoItem, 'id'>[]): Record<string, null> {
  const ids = new Set(kept.map(item => item.id))
  const removed: Record<string, null> = {}
  for (const key of Object.keys(card)) {
    const match = TASK_FIELD.exec(key)
    if (match && !ids.has(match[1]!)) removed[key] = null
  }
  return removed
}

/** Older clients can remove a row by writing only content. Exclude its planning fields from copies and shares. */
export function withoutOrphanTaskFields<T extends { kind?: unknown; type?: unknown; content?: unknown }>(object: T): T {
  if (object.kind !== 'card' || object.type !== 'todo') return object
  const items = (object.content as { items?: unknown } | null)?.items
  const kept = Array.isArray(items) ? items.filter(item => typeof item?.id === 'string') : []
  const removed = removedTaskFields(object, kept)
  if (!Object.keys(removed).length) return object
  const copy = { ...object }
  for (const key of Object.keys(removed)) Reflect.deleteProperty(copy, key)
  return copy
}
