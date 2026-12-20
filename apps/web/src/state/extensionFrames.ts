import { createSignal, type Accessor } from 'solid-js'

// PROTOTYPE (docs/extensions-prototype.md): cards that run a sandboxed page.
// Off unless switched on for this browser or built in, so a synced card does nothing elsewhere.

const read = (key: string) => { try { return localStorage.getItem(key) } catch { return null } }
export const extensionsOn = import.meta.env.VITE_PROTO_EXTENSIONS === '1' || read('doggynote.proto.extensions') === '1'
export const isExtensionCard = (c: { type: string } | null | undefined) => extensionsOn && c?.type === 'extension'

export type ExtensionContent = { extension: string; query?: string; summary?: string; height?: number; data?: Record<string, unknown> }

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
    /** The card being used never waits. */
    now() { if (!granted()) { leaveQueue(); start() } },
    release() {
      leaveQueue(); live.delete(claim); set(false)
      while (waiting.length && live.size < LIMIT) { const next = waiting.shift()!; live.add(next); next.set(true) }
    },
  }
}
