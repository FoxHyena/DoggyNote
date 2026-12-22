import { Show, createEffect, createMemo, on, onCleanup } from 'solid-js'
import type { Card } from '@doggynote/core'
import { surfaces } from '@doggynote/theme'
import * as doc from '../state/doc.ts'
import { API_BASE } from '../state/api.ts'
import { camera, editingId, endEdit } from '../state/ui.ts'
import { touch } from '../state/device.ts'
import { claimFrame, isExtensionCard, isStopped, stopExtension, type ExtensionContent } from '../state/extensionFrames.ts'
import { exporting } from '../state/export.ts'
import { theme } from '../theme.ts'
import { revealEditCaret } from '../canvas/Canvas.tsx'
import './extension.css'

// PROTOTYPE (docs/extensions-prototype.md). The frame is untrusted: it gets this card's
// data and the theme, over a port only this card holds, and can change the card only
// while the person is using it (double-click; Escape or a click outside ends it).

const MAX_DATA = 32 * 1024
/** A field that saves on change does so as focus leaves it, just after a press on the board ended the edit. */
const LAST_SAVE_MS = 500
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))

export function ExtensionCard(props: { card: Card; editing: boolean; lod: boolean; readOnly: boolean }) {
  const id = props.card.id
  const content = () => (props.card.content ?? {}) as unknown as ExtensionContent
  const name = () => String(content().extension)
  const halted = () => isStopped(name())
  const summary = () => halted() ? 'Stopped: this extension tried to take over the keyboard. Reload to run it again.' : (typeof content().summary === 'string' && content().summary) || 'Extension'
  const height = () => Math.max(60, Math.min(800, Number(content().height) || 160))
  const active = () => props.editing && !props.readOnly
  // The app can't see focus move from one frame to another, so no other page runs while one is in use.
  const paused = createMemo(() => editingId() !== id && isExtensionCard(doc.getCard(editingId())))
  const src = () => `${API_BASE}/api/extension-frames/${encodeURIComponent(name())}${typeof content().query === 'string' ? `?${content().query}` : ''}`
  const slot = claimFrame()
  onCleanup(slot.release)
  createEffect(() => { if (halted()) slot.release(); else if (active()) slot.now() })

  return <div class="ext-card" data-testid="extension-card" style={{ height: `${height()}px` }}>
    <Show when={slot.granted() && !props.lod && !halted() && !paused()} fallback={<p class="ext-summary" data-testid="extension-summary">{summary()}</p>}>
      <Frame />
      {/* WebKit sends touches into a frame even when it's inert with pointer-events: none. */}
      <Show when={!active()}><div class="ext-cover" /></Show>
      {/* A picture of the board can't see inside the frame, so it shows the summary. The page keeps running underneath. */}
      <Show when={exporting()}><p class="ext-summary ext-picture">{summary()}</p></Show>
    </Show>
  </div>

  function Frame() {
    let frame!: HTMLIFrameElement
    let port: MessagePort | undefined
    const send = (message: object) => port?.postMessage(message)
    const stored = () => JSON.stringify(content().data ?? {})
    let before = '', changed = false, leftAt = -Infinity

    function receive(message: unknown) {
      if (!message || typeof message !== 'object') return
      const m = message as { type?: unknown; data?: unknown; summary?: unknown; top?: unknown; bottom?: unknown; dy?: unknown; x?: unknown; y?: unknown; results?: unknown }
      if (m.type === 'probe') { frame.dataset.probe = JSON.stringify(m.results); return }
      const lastSave = !active() && m.type === 'set' && performance.now() - leftAt < LAST_SAVE_MS
      if (!active() && !lastSave) return
      if (m.type === 'exit') {
        endEdit()
        document.querySelector<HTMLElement>('.viewport')?.focus({ preventScroll: true })
      } else if (m.type === 'set' && m.data && typeof m.data === 'object' && !Array.isArray(m.data)) {
        // Keep exactly what was measured: a message can also carry Maps and buffers, which JSON leaves out.
        const json = JSON.stringify(m.data)
        if (json.length > MAX_DATA) return
        const next = { ...content(), data: JSON.parse(json) as Record<string, unknown>, ...(typeof m.summary === 'string' && { summary: m.summary.slice(0, 200) }) }
        const patch = { content: next } as unknown as Partial<Card>
        if (!lastSave) return doc.transient(id, patch)
        // The edit is already over: join its undo step, or make one if it had changed nothing.
        if (changed) doc.amend(id, patch)
        else doc.update({ [id]: patch })
        changed = true
      } else if (m.type === 'field') {
        // For caretRect in Canvas.tsx. Kept inside the card, so a page can't pan the board somewhere else.
        const inside = (n: number) => clamp(n, 0, height())
        if (Number.isFinite(m.top) && Number.isFinite(m.bottom)) { frame.dataset.field = `${inside(m.top as number)} ${inside(m.bottom as number)}`; revealEditCaret() }
        else delete frame.dataset.field
      } else if (m.type === 'zoom' && [m.dy, m.x, m.y].every(Number.isFinite)) {
        // Limited, or huge values would overflow the zoom to NaN and lose the board.
        const box = frame.getBoundingClientRect(), z = camera().zoom
        const x = clamp((m.x as number) * z, 0, box.width), y = clamp((m.y as number) * z, 0, box.height)
        frame.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: clamp(m.dy as number, -500, 500), clientX: box.left + x, clientY: box.top + y }))
      }
    }

    const hello = (e: MessageEvent) => {
      // Its origin is opaque ("null"), so the window itself is the only identity to check.
      if (e.source !== frame.contentWindow || e.data?.dn !== 'ready') return
      port?.close()
      const channel = new MessageChannel()
      port = channel.port1
      port.onmessage = (event) => receive(event.data)
      frame.contentWindow!.postMessage({ dn: 'init', theme: surfaces[theme()], data: JSON.parse(JSON.stringify(content().data ?? {})), active: active() }, '*', [channel.port2])
      frame.dataset.ready = ''
    }
    window.addEventListener('message', hello)
    onCleanup(() => { window.removeEventListener('message', hello); port?.close() })

    createEffect(on(theme, (t) => send({ theme: surfaces[t] }), { defer: true }))
    createEffect(on(stored, (data) => send({ data: JSON.parse(data) }), { defer: true }))
    createEffect(on(active, (now, was) => {
      if (now) { before = stored(); changed = false; leftAt = -Infinity }
      else if (was) { changed = stored() !== before; leftAt = performance.now() }
      send({ active: now })
      if (now) queueMicrotask(() => frame.focus({ preventScroll: true }))
      // Leaving: hand focus back ourselves, so only a page that takes it again is caught below.
      // (On touch the board would show a focus ring, so just let go.)
      else if (document.activeElement === frame) touch() ? frame.blur() : document.querySelector<HTMLElement>('.viewport')?.focus({ preventScroll: true })
    }))

    // Focus moving into a frame blurs our window.
    const guard = () => { if (!active() && document.activeElement === frame) stopExtension(name()) }
    window.addEventListener('blur', guard)
    onCleanup(() => window.removeEventListener('blur', guard))

    // `inert` also stops the page inside from taking keyboard focus while you type elsewhere.
    return <iframe ref={frame} src={src()} title={summary()} sandbox="allow-scripts" allow="" referrerpolicy="no-referrer" inert={!active()} data-testid="extension-frame" />
  }
}
