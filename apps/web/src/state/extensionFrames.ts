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
if (extensionsOn) document.addEventListener('focusin', (e) => { if (!(e.target instanceof HTMLIFrameElement)) lastFocus = e.target as HTMLElement })

/** Stop it everywhere, then give the keyboard back to the field that had it. */
export function stopExtension(extension: string) {
  setStopped((s) => new Set(s).add(extension))
  if (lastFocus?.isConnected) lastFocus.focus({ preventScroll: true })
}
