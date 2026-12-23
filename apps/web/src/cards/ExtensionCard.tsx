import { Show, createEffect, createMemo, createSignal, on, onCleanup } from 'solid-js'
import { EXTENSION_BRIDGE, EXTENSION_CAPS, EXTENSION_FRAME, extensionData, extensionTooBig, isExtensionField, profileName, type Card, type Transaction } from '@doggynote/core'
import { surfaces } from '@doggynote/theme'
import * as doc from '../state/doc.ts'
import { API_BASE } from '../state/api.ts'
import { user } from '../state/session.ts'
import { setNotification } from '../state/extensionNotify.ts'
import { camera, editingId, endEdit } from '../state/ui.ts'
import { touch } from '../state/device.ts'
import { claimFrame, clockOffset, extensionCan, extensionPage, isFollowing, isStopped, kit, onRoomMessages, runsPage, saves, showsErrors, stopExtension, tellRoom, watchPublished, type ExtensionContent } from '../state/extensionFrames.ts'
import { exporting } from '../state/export.ts'
import { theme } from '../theme.ts'
import { Icon } from '../ui/icons.tsx'
import { revealEditCaret } from '../canvas/Canvas.tsx'
import './extension.css'

// docs/extensions-prototype.md. The frame is untrusted: it gets this card's
// data and the theme, over a port only this card holds, and can change the card only
// while the person is using it (double-click; Escape or a click outside ends it).
// Everyone else with the board open sees each change live, whether or not they're using it too.

/** A field that saves on change does so as focus leaves it, just after a press on the board ended the edit. */
const LAST_SAVE_MS = 500
type Fields = Record<string, unknown>
/** Undefined for what JSON can't hold, such as a loop. */
const json = (value: unknown) => { try { return JSON.stringify(value) as string | undefined } catch { return undefined } }
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))

export function ExtensionCard(props: { card: Card; editing: boolean; lod: boolean; readOnly: boolean }) {
  const id = props.card.id
  const content = () => (props.card.content ?? {}) as unknown as ExtensionContent
  const name = () => String(content().extension)
  const halted = () => isStopped(name())
  const saved = () => (props.card as unknown as { extSummary?: unknown }).extSummary
  const summary = () => halted() ? 'Stopped: this extension tried to take over the keyboard. Reload to run it again.' : [saved(), content().summary].find((s): s is string => typeof s === 'string' && !!s) ?? 'Extension'
  const height = () => Math.max(60, Math.min(800, Number(content().height) || 160))
  const active = () => props.editing && !props.readOnly
  // The app can't see focus move from one frame to another, so no other page runs while one is in use.
  const paused = createMemo(() => editingId() !== id && runsPage(doc.getCard(editingId())))
  const testPage = () => `${API_BASE}/api/extension-frames/${encodeURIComponent(name())}${typeof content().query === 'string' ? `?${content().query}` : ''}`
  // A new version waits until this person has finished with the one they're using.
  const src = createMemo<string | null | undefined>((was) => { const now = extensionPage(name(), testPage()); return active() && was && now && !kit ? was : now })
  /** Who's using it, only where an admin allowed the extension to know. */
  const me = createMemo(() => { const u = user(); return u && extensionCan(name(), 'name') ? { id: u.id, name: profileName(u) } : null }, null, { equals: (a, b) => a?.id === b?.id && a?.name === b?.name })
  const notifying = createMemo(() => extensionCan(name(), 'notify') && isFollowing(id))
  // What went wrong in the page, first thing first. A new version starts clean.
  const [problem, setProblem] = createSignal('')
  const report = (text: string) => setProblem((first) => first || text.slice(0, 300))
  createEffect(on(src, () => setProblem('')))
  onCleanup(watchPublished())
  // Only for a page that can run, so extensions that are off don't take places from the others.
  const runs = createMemo(() => !!src() && !halted())
  const slot = createMemo(() => { if (!runs()) return; const mine = claimFrame(); onCleanup(mine.release); return mine })
  createEffect(() => { if (active()) slot()?.now() })

  return <div class="ext-card" data-testid="extension-card" style={{ height: `${height()}px` }}>
    <Show when={slot()?.granted() && !props.lod && !paused() && src()} fallback={<div class="ext-summary" data-testid="extension-summary">{summary()}<Show when={src() === null}><small>This extension isn’t running. An admin can turn it on.</small></Show></div>}>
      <Frame />
      {/* WebKit sends touches into a frame even when it's inert with pointer-events: none. */}
      <Show when={!active()}><div class="ext-cover" /></Show>
      <Show when={problem() && showsErrors(name())}>
        <div class="ext-problem" role="status" data-testid="extension-problem"><span>{problem()}</span><button type="button" aria-label="Hide this error" title="Hide" onPointerDown={(e) => e.stopPropagation()} onClick={() => setProblem('')}><Icon name="close" size={14} /></button></div>
      </Show>
      {/* A picture of the board can't see inside the frame, so it shows the summary. The page keeps running underneath. */}
      <Show when={exporting()}><p class="ext-summary ext-picture">{summary()}</p></Show>
    </Show>
  </div>

  function Frame() {
    let frame!: HTMLIFrameElement
    let port: MessagePort | undefined
    const send = (message: object) => port?.postMessage(message)
    const stored = () => JSON.stringify(extensionData(props.card))
    // This session of use: each value as it was before, as we last set it, and its undo step once it has one.
    let before: Fields = {}, mine: Fields = {}, step: Transaction | undefined, using = false, leftAt = -Infinity
    // Set here but not saved yet. Shown over what arrives from other people meanwhile.
    let pending: Fields = {}, saveTimer: ReturnType<typeof setTimeout> | undefined

    /** The last dn.set that got here. The page keeps showing newer ones of its own until they do too. */
    let seen = 0, correction: ReturnType<typeof setTimeout> | undefined
    const shown = () => JSON.parse(JSON.stringify(extensionData({ ...props.card, ...pending }))) as Fields
    const show = () => send({ data: shown(), seen })

    function save() {
      clearTimeout(saveTimer)
      saveTimer = undefined
      if (!Object.keys(pending).length) return
      const patch = pending as Partial<Card>
      pending = {}
      saves.spend(performance.now())
      doc.transient(id, patch)
      doc.checkpoint(id, patch)
    }
    /** One session of use is one undo step, with what leaving it saved. */
    function finish() {
      save()
      step = doc.remember(id, before, mine, step)
    }
    function set(data: object, text: unknown) {
      const patch: Fields = {}
      // Keep exactly what's measured: a message can also carry Maps and buffers, which JSON leaves out.
      const values = json(data)
      for (const [k, v] of Object.entries(values === undefined ? {} : JSON.parse(values) as Fields)) patch[`ext_${k}`] = v
      if (typeof text === 'string') patch.extSummary = text.slice(0, EXTENSION_CAPS.summary)
      const next = { ...props.card, ...pending, ...patch }
      // Refused: show the page what's really there.
      if (values === undefined || !Object.keys(patch).every(isExtensionField) || extensionTooBig(next, EXTENSION_CAPS)) {
        report(`dn.set wasn’t saved. Values need to be plain JSON with simple names, ${EXTENSION_CAPS.values} at most and ${EXTENSION_CAPS.bytes / 1024} KB together.`)
        return show()
      }
      // Something else was done since: this is a step of its own.
      if (step && !doc.isNewestStep(step)) { before = {}; mine = {}; step = undefined }
      for (const k of Object.keys(patch)) {
        const now = (k in pending ? pending[k] : (doc.snapshot(id, [k]) as Fields)[k]) ?? null
        // Someone else changed it since we last did: undo goes back to theirs, not past it.
        if (!(k in mine) || json(now) !== json(mine[k])) before[k] = now
      }
      Object.assign(mine, patch)
      Object.assign(pending, patch)
      // The edit is already over.
      if (!active()) return finish()
      saveTimer ??= setTimeout(save, saves.wait(performance.now()))
    }

    function receive(message: unknown) {
      if (!message || typeof message !== 'object') return
      const m = message as { type?: unknown; data?: unknown; summary?: unknown; top?: unknown; bottom?: unknown; dy?: unknown; x?: unknown; y?: unknown; results?: unknown; text?: unknown; n?: unknown; key?: unknown; at?: unknown }
      if (m.type === 'probe') { frame.dataset.probe = JSON.stringify(m.results); return }
      if (m.type === 'error') { if (typeof m.text === 'string') report(m.text); return }
      const lastSave = !active() && m.type === 'set' && performance.now() - leftAt < LAST_SAVE_MS
      if (m.type === 'set' && Number.isFinite(m.n)) seen = m.n as number
      // Alongside the last save, as a page may do both when a field is left.
      if (m.type === 'notify' && (active() || performance.now() - leftAt < LAST_SAVE_MS)) {
        const { n } = m
        void setNotification(id, name(), m.key, m.at, m.text).then((problem) => { if (problem) report(problem); send({ answer: n, ok: !problem }) })
        return
      }
      if (!active() && !lastSave) {
        if (m.type === 'notify') { report('dn.notify did nothing: it works only while you’re using the card. Check dn.active first.'); send({ answer: m.n, ok: false }) }
        if (m.type === 'set' || m.type === 'live') report(`${m.type === 'set' ? 'dn.set' : 'dn.broadcast'} did nothing: it works only while you’re using the card. Check dn.active first.`)
        // Not saved, so put back what's really there. Not at once, or a page that answers by setting it again would spin.
        if (m.type === 'set') correction ??= setTimeout(() => { correction = undefined; show() }, 100)
        return
      }
      if (m.type === 'exit') {
        endEdit()
        document.querySelector<HTMLElement>('.viewport')?.focus({ preventScroll: true })
      } else if (m.type === 'set' && m.data && typeof m.data === 'object' && !Array.isArray(m.data)) {
        set(m.data, m.summary)
      } else if (m.type === 'live') {
        const message = json(m.data)
        if (message === undefined || !tellRoom(id, message)) report(`dn.broadcast dropped a message. Messages need to be plain JSON, ${EXTENSION_FRAME.bytes / 1024} KB at most in 50 ms.`)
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
      seen = 0
      frame.contentWindow!.postMessage({ dn: 'init', version: EXTENSION_BRIDGE, theme: surfaces[theme()], dark: theme() === 'dark', data: shown(), seen, clock: clockOffset(), me: me(), notifying: notifying(), active: active() }, '*', [channel.port2])
      frame.dataset.ready = ''
    }
    window.addEventListener('message', hello)
    onCleanup(() => { window.removeEventListener('message', hello); port?.close(); clearTimeout(correction); if (using) finish() })
    window.addEventListener('pagehide', save)
    onCleanup(() => window.removeEventListener('pagehide', save))
    onCleanup(onRoomMessages(id, (messages, from) => { for (const live of messages) send({ live, from }) }))

    createEffect(on(theme, (t) => send({ theme: surfaces[t], dark: t === 'dark' }), { defer: true }))
    createEffect(on(stored, show, { defer: true }))
    createEffect(on(me, (me) => send({ me }), { defer: true }))
    createEffect(on(notifying, (notifying) => send({ notifying }), { defer: true }))
    createEffect(on(clockOffset, (clock) => send({ clock }), { defer: true }))
    createEffect(on(active, (now, was) => {
      if (now && !was) { using = true; before = {}; mine = {}; step = undefined; leftAt = -Infinity }
      else if (!now && was) { finish(); using = false; leftAt = performance.now() }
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
    return <iframe ref={frame} src={src()!} title={summary()} sandbox="allow-scripts" allow="" referrerpolicy="no-referrer" inert={!active()} data-testid="extension-frame" />
  }
}
