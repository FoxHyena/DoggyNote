import { createSignal, type Accessor } from 'solid-js'
import { EXTENSION_FRAME, type ExtensionPermission, type RoomEvent } from '@doggynote/core'
import { api } from './api.ts'

// Cards that run a sandboxed page (docs/extensions-prototype.md). On where the server has
// extensions turned on. The built-in test pages need a switch in this browser as well.

const read = (key: string) => { try { return localStorage.getItem(key) } catch { return null } }
const testPages = import.meta.env.VITE_PROTO_EXTENSIONS === '1' || read('doggynote.proto.extensions') === '1'
/** Set by `pnpm extension:dev`: show new code at once, and errors to everyone. */
export const kit = read('doggynote.extensions.dev') === '1'
/** Also while the list isn't known, such as offline: the card then says what it held. */
export const isExtensionCard = (c: { type: string } | null | undefined) => c?.type === 'extension' && (testPages || published()?.enabled !== false)

/** `state` and what follows come only with extensions this person looks after: their own, or any for an admin. */
export type PublishedExtension = {
  id: string; name: string; height: number; url: string | null
  /** What it may do now: it asked, and an admin allowed it. */
  can?: ExtensionPermission[]
  asks?: ExtensionPermission[]; allowed?: ExtensionPermission[]
  state?: 'waiting' | 'on' | 'off'; mine?: boolean; owner?: string | null; version?: number
  versions?: { version: number; size: number; createdAt: number }[]
}
type Published = { enabled: boolean; extensions: PublishedExtension[]; key: { createdAt: number; expiresAt: number; lastUsedAt: number | null } | null; /** Cards this person is notified by. */ following?: string[] }

const [published, setPublished] = createSignal<Published>()
export { published }
let asked = 0, shown = 0
/** Always asks again: a request already on its way may have left before the change you just made. */
export async function loadPublished() {
  const mine = ++asked
  const list = await api<Published>('/api/extensions')
  // A slow answer must not replace a newer one.
  if (mine > shown) { shown = mine; setPublished(list) }
}
export const runnable = () => published()?.extensions.filter((e) => e.url) ?? []

/** Where an extension's page is. Undefined until known, null if it isn't running. */
export function extensionPage(id: string, testPage: string): string | null | undefined {
  const list = published()
  return list && (list.extensions.find((e) => e.id === id)?.url ?? (testPages ? testPage : null))
}

export const extensionCan = (id: string, permission: ExtensionPermission) => !!published()?.extensions.find((e) => e.id === id)?.can?.includes(permission)
export const isFollowing = (card: string) => !!published()?.following?.includes(card)

/** Has a page to run, so using it means the others have to stop. */
export const runsPage = (c: { type: string; content?: unknown } | null | undefined) => {
  const name = String((c?.content as Partial<ExtensionContent> | undefined)?.extension)
  return isExtensionCard(c) && !isStopped(name) && !!extensionPage(name, 'test')
}

/** Its errors are for whoever looks after it. */
export const showsErrors = (id: string) => kit || !!published()?.extensions.find((e) => e.id === id)?.state

const REFRESH_MS = 60_000
/** False for someone with only a share link: they can't ask for the list. */
let signedIn = false
let watching = 0, timer: ReturnType<typeof setInterval> | undefined
const refresh = () => { if (signedIn && document.visibilityState === 'visible') loadPublished().catch(() => {}) }
/** Once signed in: load the list, and again on coming back to the app or online. */
export function startPublished() {
  signedIn = true
  refresh()
  document.addEventListener('visibilitychange', refresh)
  window.addEventListener('online', refresh)
  document.addEventListener('focusin', noteFocus)
  return () => { signedIn = false; shown = asked; document.removeEventListener('visibilitychange', refresh); window.removeEventListener('online', refresh); document.removeEventListener('focusin', noteFocus); setPublished(undefined) }
}
/** While a board shows an extension, pick up new versions and switches. */
export function watchPublished() {
  if (!watching++) timer = setInterval(refresh, REFRESH_MS)
  return () => { if (!--watching) clearInterval(timer) }
}

/** `summary` is what to show until the extension saves one of its own. */
export type ExtensionContent = { extension: string; query?: string; summary?: string; height?: number }

// Every live frame costs memory and frame time, so only this many run at once.
// The rest show their summary and start as slots free up.
const LIMIT = Number(read('doggynote.proto.extensionLimit')) || 8
type Claim = { granted: Accessor<boolean>; set: (on: boolean) => void }
const live = new Set<Claim>(), waiting: Claim[] = []

export function claimFrame() {
  const [granted, set] = createSignal(false)
  const claim: Claim = { granted, set }
  const start = () => { live.add(claim); set(true) }
  if (live.size < LIMIT) start()
  else waiting.push(claim)
  const leaveQueue = () => { const at = waiting.indexOf(claim); if (at >= 0) waiting.splice(at, 1) }
  return {
    granted,
    /** The card being used never waits: if every slot is taken, an idle card gives up its own. */
    now() {
      if (granted()) return
      leaveQueue()
      const idle = live.size >= LIMIT ? live.values().next().value : undefined
      if (idle) { live.delete(idle); idle.set(false); waiting.push(idle) }
      start()
    },
    release() {
      leaveQueue(); live.delete(claim); set(false)
      while (waiting.length && live.size < LIMIT) { const next = waiting.shift()!; live.add(next); next.set(true) }
    },
  }
}

// An idle page can still call focus() and catch what's typed elsewhere: `inert` doesn't stop it
// (Chromium and iOS Safari). So an extension that takes the keyboard while idle is stopped until reload.
const [stopped, setStopped] = createSignal<ReadonlySet<string>>(new Set())
export const isStopped = (extension: string) => stopped().has(extension)
let lastFocus: HTMLElement | null = null
const noteFocus = (e: FocusEvent) => { if (!(e.target instanceof HTMLIFrameElement)) lastFocus = e.target as HTMLElement }

/** Stop it everywhere, then give the keyboard back to the field that had it. */
export function stopExtension(extension: string) {
  setStopped((s) => new Set(s).add(extension))
  if (lastFocus?.isConnected) lastFocus.focus({ preventScroll: true })
}

// ---- saving ---------------------------------------------------------------------

/**
 * How long to wait before the next save. Quick use goes straight through; a page that saves in a
 * loop slows to one every two seconds, so it can't use up the day's free database writes.
 */
export function saveBudget(burst = 30, refillMs = 2000, gapMs = 200) {
  let tokens = burst, at = 0, last = -Infinity
  const refill = (now: number) => { tokens = Math.min(burst, tokens + (now - at) / refillMs); at = now }
  return {
    wait(now: number) {
      refill(now)
      return Math.ceil(Math.max(last + gapMs - now, tokens >= 1 ? 0 : (1 - tokens) * refillMs, 0))
    },
    spend(now: number) { refill(now); tokens = Math.max(0, tokens - 1); last = now },
  }
}
/** Setting notifications, which costs more than a save and can reach people's phones. */
export const alarms = saveBudget(10, 10_000, 0)
/** One for the whole app: only one card is in use at a time. */
export const saves = saveBudget()

// ---- live messages, through the board's room ------------------------------------
// Set up by realtime.ts. They reach whoever has the card open now, and are never saved.

/** Server time minus this device's, so a shared timer ends at the same moment for everyone. */
export const [clockOffset, setClockOffset] = createSignal(0)
type Listener = (messages: unknown[], from: string) => void
const listeners = new Map<string, Listener>()
let room: ((frame: string) => void) | null = null
export const connectRoom = (send: ((frame: string) => void) | null) => { room = send }
export const fromRoom = (event: Extract<RoomEvent, { type: 'ext' }>) => listeners.get(event.id)?.(event.messages, event.from)
export function onRoomMessages(id: string, listener: Listener) {
  listeners.set(id, listener)
  return () => { if (listeners.get(id) === listener) listeners.delete(id) }
}

const BATCH_MS = 50
let batch: { id: string; json: string[]; size: number } | null = null
const frameOf = (b: { id: string; json: string[] }) => `{"type":"ext","id":${JSON.stringify(b.id)},"messages":[${b.json.join(',')}]}`
/** Sent together every 50 ms, so a fast page stays within the room's limit. What doesn't fit is dropped: false. */
export function tellRoom(id: string, json: string) {
  if (batch && batch.id !== id) flushRoom()
  if (!batch) { batch = { id, json: [], size: frameOf({ id, json: [] }).length }; setTimeout(flushRoom, BATCH_MS) }
  if (batch.size + json.length + 1 > EXTENSION_FRAME.bytes) return false
  batch.json.push(json)
  batch.size += json.length + 1
  return true
}
function flushRoom() {
  if (batch?.json.length) room?.(frameOf(batch))
  batch = null
}
