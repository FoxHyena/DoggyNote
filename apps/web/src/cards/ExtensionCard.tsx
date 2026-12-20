import { Show, createEffect, on, onCleanup } from 'solid-js'
import type { Card } from '@doggynote/core'
import { surfaces } from '@doggynote/theme'
import * as doc from '../state/doc.ts'
import { API_BASE } from '../state/api.ts'
import { camera, endEdit } from '../state/ui.ts'
import { claimFrame, type ExtensionContent } from '../state/extensionFrames.ts'
import { theme } from '../theme.ts'
import './extension.css'

// PROTOTYPE (docs/extensions-prototype.md). The frame is untrusted: it gets this card's
// data and the theme, over a port only this card holds, and can change the card only
// while the person is using it (double-click; Escape or a click outside ends it).

const MAX_DATA = 32 * 1024

export function ExtensionCard(props: { card: Card; editing: boolean; lod: boolean; readOnly: boolean }) {
  const id = props.card.id
  const content = () => (props.card.content ?? {}) as unknown as ExtensionContent
  const summary = () => (typeof content().summary === 'string' && content().summary) || 'Extension'
  const height = () => Math.max(60, Math.min(800, Number(content().height) || 160))
  const active = () => props.editing && !props.readOnly
  const src = () => `${API_BASE}/api/extension-frames/${encodeURIComponent(String(content().extension))}${typeof content().query === 'string' ? `?${content().query}` : ''}`
  const slot = claimFrame()
  onCleanup(slot.release)
  createEffect(() => { if (active()) slot.now() })

  return <div class="ext-card" data-testid="extension-card" style={{ height: `${height()}px` }}>
    <Show when={slot.granted() && !props.lod} fallback={<p class="ext-summary" data-testid="extension-summary">{summary()}</p>}>
      <Frame />
      {/* WebKit sends touches into a frame even when it's inert with pointer-events: none. */}
      <Show when={!active()}><div class="ext-cover" /></Show>
    </Show>
  </div>

  function Frame() {
    let frame!: HTMLIFrameElement
    let port: MessagePort | undefined
    const send = (message: object) => port?.postMessage(message)

    function receive(message: unknown) {
      if (!message || typeof message !== 'object') return
      const m = message as { type?: unknown; data?: unknown; summary?: unknown; dy?: unknown; x?: unknown; y?: unknown; results?: unknown }
      if (m.type === 'probe') { frame.dataset.probe = JSON.stringify(m.results); return }
      if (!active()) return
      if (m.type === 'exit') {
        endEdit()
        document.querySelector<HTMLElement>('.viewport')?.focus({ preventScroll: true })
      } else if (m.type === 'set' && m.data && typeof m.data === 'object' && !Array.isArray(m.data) && JSON.stringify(m.data).length <= MAX_DATA) {
        const next = { ...content(), data: m.data as Record<string, unknown>, ...(typeof m.summary === 'string' && { summary: m.summary.slice(0, 200) }) }
        doc.transient(id, { content: next } as unknown as Partial<Card>)
      } else if (m.type === 'zoom' && [m.dy, m.x, m.y].every(Number.isFinite)) {
        const box = frame.getBoundingClientRect(), z = camera().zoom
        frame.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: m.dy as number, clientX: box.left + (m.x as number) * z, clientY: box.top + (m.y as number) * z }))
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
    createEffect(on(() => JSON.stringify(content().data ?? {}), (data) => send({ data: JSON.parse(data) }), { defer: true }))
    createEffect(on(active, (now) => {
      send({ active: now })
      if (now) queueMicrotask(() => frame.focus({ preventScroll: true }))
    }))

    // `inert` also stops the page inside from taking keyboard focus while you type elsewhere.
    return <iframe ref={frame} src={src()} title={summary()} sandbox="allow-scripts" allow="" referrerpolicy="no-referrer" inert={!active()} data-testid="extension-frame" />
  }
}
