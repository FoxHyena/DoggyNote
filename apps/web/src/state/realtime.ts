import { createEffect, createMemo, createRoot, createSignal, on, onCleanup } from 'solid-js'
import { createStore, reconcile } from 'solid-js/store'
import * as Y from 'yjs'
import { surfaces } from '@doggynote/theme'
import { theme } from '../theme.ts'
import { Awareness } from 'y-protocols/awareness'
import { PERSON_COLORS, isPersonColor, type PersonColor, profileName, decodeUpdate, encodeUpdate, type LivePoint, type LivePresence, type LivePreview, type RoomEvent } from '@doggynote/core'
import { API_BASE, api } from './api.ts'
import { updateProfile, user } from './session.ts'
import { canReadBoard } from './access.ts'
import { boardId, camera, editingId, selection, setCamera, viewport } from './ui.ts'
import * as doc from './doc.ts'
import { setRoomLive, syncNow, syncState } from './sync.ts'
import { rectOf } from '../canvas/layout.ts'
import { connectRoom, fromRoom, setClockOffset } from './extensionFrames.ts'

const [room, setRoom] = createStore<{ members: LivePresence[] }>({ members: [] })
export const members = () => room.members
// This page's earlier sessions. A suspended page (iOS) can lose its socket
// without the close reaching the room, which then lists the old session until
// it times out; it is still us, so never draw it as another device.
const pastSessions = new Set<string>()
const setMembers = (next: LivePresence[]) => setRoom('members', reconcile(next.filter((m) => !pastSessions.has(m.sessionId)), { key: 'sessionId' }))
/** The room's own list: once it stops naming an old session, that one has gone for good. */
function roomMembers(next: LivePresence[]) {
  for (const id of pastSessions) if (!next.some((m) => m.sessionId === id)) pastSessions.delete(id)
  setMembers(next)
  const self = next.find(m => m.sessionId === selfSession())
  const current = user()
  if (current && self?.userId === current.id && self.personColor !== undefined && self.personColor !== (current.personColor ?? null)) {
    updateProfile({ ...current, personColor: self.personColor })
  }
}
export const [liveState, setLiveState] = createSignal<'connecting' | 'live' | 'offline'>('connecting')
export const [selfSession, setSelfSession] = createSignal('')
export const [following, setFollowing] = createSignal<string | null>(null)
type Ping = Extract<RoomEvent, { type: 'ping' }> & { until: number }
export const [pings, setPings] = createSignal<Ping[]>([])
export const peers = () => members().filter((m) => m.sessionId !== selfSession())
export function sessionName(p: LivePresence) {
  const sessions = members().filter((m) => m.userId === p.userId).sort((a, b) => a.sessionId.localeCompare(b.sessionId))
  return `${profileName(p)}${sessions.length > 1 ? ` · device ${sessions.findIndex((m) => m.sessionId === p.sessionId) + 1}` : ''}`
}
export function automaticColor(id: string): PersonColor {
  let hash = 0
  for (const ch of id) hash = ((hash * 31) + ch.charCodeAt(0)) | 0
  return PERSON_COLORS[Math.abs(hash) % PERSON_COLORS.length]!
}
export function personColor(id: string, preference?: PersonColor | null): PersonColor {
  const color = preference !== undefined ? preference : id === user()?.id ? user()?.personColor : members().find(m => m.userId === id)?.personColor
  return isPersonColor(color) ? color : automaticColor(id)
}
// CodeMirror needs a concrete colour. Read the same palette as the CSS theme
// without forcing a style calculation for each live presence frame.
const caretTokens = { sky: 'personSky', ball: 'personBall', lilac: 'personLilac', collar: 'personCollar', gold: 'personGold', peach: 'personPeach' } as const
const caretColor = (id: string, preference?: PersonColor | null) => surfaces[theme()][caretTokens[personColor(id, preference)]]
export const initials = (name: string) => name.slice(0, 2).toUpperCase()
export function personStyle(id: string, preference?: PersonColor | null) {
  const color = personColor(id, preference)
  return { '--person-color': `var(--dn-person-${color})`, '--person-ink': 'var(--dn-person-ink)' }
}
// Keep the mouse in window coordinates: a camera move changes the board point
// underneath it even when no new pointermove arrives (trackpad pan/zoom).
let socket: WebSocket | null = null, pointer: LivePoint | null = null
let caret: LivePresence['caret'] = null
const previews = new Map<string, LivePreview>()
let sendTimer: ReturnType<typeof setTimeout> | null = null, lastSend = 0
const awareness = new Map<string, Awareness>()

export function stopFollowing() { setFollowing(null) }
export function follow(sessionId: string) { setFollowing(sessionId); applyFollow() }
function applyFollow() {
  const leader = peers().find((m) => m.sessionId === following())
  if (!leader) return stopFollowing()
  const v = viewport(), c = leader.camera
  const next = { ...c, x: c.x + (leader.width - v.width) / (2 * c.zoom), y: c.y + (leader.height - v.height) / (2 * c.zoom) }, previous = camera()
  if (next.x !== previous.x || next.y !== previous.y || next.zoom !== previous.zoom) setCamera(next)
}
function sendPresence() {
  sendTimer = null
  if (socket?.readyState !== WebSocket.OPEN || !selfSession()) return
  lastSend = performance.now()
  const v = viewport(), c = camera()
  const at = pointer ? { x: c.x + (pointer.x - v.left) / c.zoom, y: c.y + (pointer.y - v.top) / c.zoom } : null
  socket.send(JSON.stringify({ type: 'presence', pointer: at, selection: [...selection()].slice(0, 100), editing: editingId(), camera: c, width: Math.max(1, v.width), height: Math.max(1, v.height), previews: [...previews.values()].slice(0, 100), caret }))
}
export function schedulePresence() {
  sendTimer ??= setTimeout(sendPresence, Math.max(0, 75 - (performance.now() - lastSend)))
}
export function clearLivePreviews() { previews.clear(); schedulePresence() }
export function pingAt(point?: LivePoint) {
  if (socket?.readyState !== WebSocket.OPEN || !selfSession()) return
  const c = camera(), v = viewport(), selected = [...selection()][0], card = selected ? rectOf(selected) : null
  const box = card
  const at = point ?? (box ? { x: box.x + box.w / 2, y: box.y + box.h / 2 } : { x: c.x + v.width / (2 * c.zoom), y: c.y + v.height / (2 * c.zoom) })
  // Keep pings outside the presence rate window on the server.
  const ws = socket
  setTimeout(() => { if (ws === socket && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping', point: at })) }, Math.max(0, 75 - (performance.now() - lastSend)))
}

/** Translate board-room relative positions to CodeMirror's awareness protocol. */
export function noteAwareness(id: string) {
  const a = new Awareness(doc.noteDoc(id))
  awareness.set(id, a)
  const color = caretColor(user()?.id ?? '')
  a.setLocalStateField('user', { name: user() ? profileName(user()!) : '', color, colorLight: color + '33' })
  const changed = (_changes: unknown, origin: unknown) => {
    if (origin === 'remote') return
    const state = a.getLocalState()?.cursor
    caret = state ? { anchor: encodeUpdate(Y.encodeRelativePosition(state.anchor)), head: encodeUpdate(Y.encodeRelativePosition(state.head)) } : null
    schedulePresence()
  }
  a.on('change', changed)
  updateAwareness()
  return { awareness: a, dispose() { a.off('change', changed); a.destroy(); awareness.delete(id); caret = null; schedulePresence() } }
}
export function updateAwareness() {
  for (const [id, a] of awareness) {
    const local = a.getLocalState()?.user
    const me = user()
    if (local && me) {
      const color = caretColor(me.id, me.personColor)
      if (local.name !== profileName(me) || local.color !== color) a.setLocalStateField('user', { ...local, name: profileName(me), color, colorLight: color + '33' })
    }
    if (doc.isNoteComposing(id)) continue
    const states = a.getStates()
    const removed = [...states.keys()].filter((client) => client !== a.clientID)
    for (const client of removed) states.delete(client)
    let client = 1
    for (const m of peers()) {
      if (m.editing !== id || !m.caret) continue
      while (client === a.clientID) client++
      const color = caretColor(m.userId, m.personColor)
      try { states.set(client++, { user: { name: sessionName(m), color, colorLight: color + '33' }, cursor: { anchor: Y.decodeRelativePosition(decodeUpdate(m.caret.anchor)), head: Y.decodeRelativePosition(decodeUpdate(m.caret.head)) } }) } catch { /* A malformed caret cannot break editing. */ }
    }
    a.emit('change', [{ added: [], updated: [...states.keys()].filter((id) => id !== a.clientID), removed }, 'remote'])
  }
}

export function installRealtime() {
  return createRoot((dispose) => {
    let generation = 0, retry: ReturnType<typeof setTimeout> | null = null, activeBoard = ''
    // A window can open behind another app (a relaunch after an update) and
    // never see a blur, so start from whether it actually has focus.
    let blurred = !document.hasFocus()
    const disconnect = () => {
      generation++; if (retry) clearTimeout(retry)
      retry = null; socket?.close(); socket = null
      if (selfSession()) pastSessions.add(selfSession())
      setMembers([]); setSelfSession(''); setPings([]); previews.clear(); pointer = null; caret = null; stopFollowing(); updateAwareness()
    }
    const connect = async () => {
      disconnect()
      const current = generation, board = activeBoard
      if (!board || !user() || document.hidden || !navigator.onLine) { setLiveState('offline'); return }
      setLiveState('connecting')
      const failed = () => {
        if (current !== generation) return
        performance.clearMarks('doggynote.live.connection-failure'); performance.mark('doggynote.live.connection-failure')
        if (selfSession()) pastSessions.add(selfSession())
        setLiveState('offline'); setMembers([]); setSelfSession(''); stopFollowing(); updateAwareness()
        retry = setTimeout(() => void connect(), 2000 + Math.random() * 1000)
      }
      try {
        const { ticket } = await api<{ ticket: string }>(`/api/boards/${encodeURIComponent(board)}/live-ticket`, { method: 'POST', json: {} })
        if (current !== generation) return
        const url = new URL(`${API_BASE}/api/boards/${encodeURIComponent(board)}/live`, location.href)
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
        const ws = new WebSocket(url); socket = ws
        ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', ticket }))
        ws.onclose = failed; ws.onerror = () => ws.close()
        ws.onmessage = (message) => {
          if (current !== generation) return
          let event: RoomEvent | { type: 'ready'; sessionId: string; now?: number }
          try { event = JSON.parse(message.data) } catch { return }
          if (event.type === 'ready') { if (event.now) setClockOffset(event.now - Date.now()); setSelfSession(event.sessionId); setLiveState('live'); schedulePresence(); void syncNow() }
          if (event.type === 'ext') fromRoom(event)
          if (event.type === 'changed') {
            window.dispatchEvent(new Event('doggynote:board-changed'))
            const start = performance.now()
            void syncNow().then(() => {
              if (syncState() !== 'idle') return
              performance.clearMeasures('doggynote.live.convergence')
              performance.measure('doggynote.live.convergence', { start, end: performance.now() })
            })
          }
          if (event.type === 'members') { roomMembers(event.members); updateAwareness(); if (following()) applyFollow() }
          if (event.type === 'ping') {
            setPings((all) => [...all.filter((p) => p.until > Date.now()).slice(-9), { ...event, until: Date.now() + 3000 }])
            setTimeout(() => setPings((all) => all.filter((p) => p.until > Date.now())), 3000)
          }
        }
      } catch { failed() }
    }
    const roomKey = createMemo(() => user() && canReadBoard(boardId()) && !doc.previewing() ? `${user()!.id}:${boardId()}` : '')
    createEffect(on(roomKey, (key) => { activeBoard = key ? boardId() : ''; void connect() }))
    createEffect(() => setRoomLive(liveState() === 'live'))
    createEffect(() => { camera(); viewport(); selection(); editingId(); schedulePresence() })
    const move = (e: PointerEvent) => {
      const canvas = (e.target as Element)?.closest?.('[data-testid="canvas"]')
      if (blurred || document.hidden || !canvas || e.pointerType === 'touch') { pointer = null; schedulePresence(); return }
      pointer = { x: e.clientX, y: e.clientY }; schedulePresence()
    }
    const manual = (e: Event) => { if (e.type === 'pointerdown') blurred = false; const target = e.target as Element; if (target?.closest?.('[data-testid="canvas"]') && !target.closest('.follow-banner')) stopFollowing() }
    const key = (e: KeyboardEvent) => { if (following() && (e.key === 'Escape' || e.key.startsWith('Arrow'))) stopFollowing(); if (e.key === 'Escape') { previews.clear(); schedulePresence() } }
    const finishGesture = clearLivePreviews
    const visibility = () => { if (document.hidden) { disconnect(); setLiveState('offline') } else void connect() }
    const leave = () => { pointer = null; schedulePresence() }
    // A visible window can still be behind another app. Keep its room alive,
    // but do not resurrect the last mouse position until a fresh focused move.
    const blur = () => { blurred = true; leave() }
    const focus = () => { blurred = false }
    const transientOff = doc.onTransient((id, patch) => {
      const o = doc.base(id)
      if (o && o.kind === 'card' && o.boardId === activeBoard && ('x' in patch || 'y' in patch || 'w' in patch || 'h' in patch) && id !== editingId()) {
        const r = rectOf(id); if (r) previews.set(id, { id, ...r }); schedulePresence()
      }
    })
    const outOff = doc.onOutbox(() => {
      for (const p of doc.pendingOutbox()) if ('x' in p.patch || 'y' in p.patch || 'w' in p.patch || 'h' in p.patch) previews.delete(p.id)
      schedulePresence()
    })
    createEffect(on([theme, () => user()?.displayName, () => user()?.personColor], () => { updateAwareness(); schedulePresence() }))
    const heartbeat = setInterval(schedulePresence, 10_000)
    connectRoom((frame) => { if (socket?.readyState === WebSocket.OPEN && selfSession()) socket.send(frame) })
    window.addEventListener('pointermove', move); window.addEventListener('pointerdown', manual, true); window.addEventListener('wheel', manual, true); window.addEventListener('keydown', key, true)
    window.addEventListener('pointerup', finishGesture); window.addEventListener('pointercancel', finishGesture)
    document.addEventListener('visibilitychange', visibility); window.addEventListener('online', visibility); window.addEventListener('offline', visibility); document.addEventListener('pointerleave', leave)
    window.addEventListener('blur', blur); window.addEventListener('focus', focus)
    onCleanup(() => {
      disconnect(); connectRoom(null); transientOff(); outOff(); clearInterval(heartbeat); if (sendTimer) clearTimeout(sendTimer); sendTimer = null
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerdown', manual, true); window.removeEventListener('wheel', manual, true); window.removeEventListener('keydown', key, true)
      window.removeEventListener('pointerup', finishGesture); window.removeEventListener('pointercancel', finishGesture)
      document.removeEventListener('visibilitychange', visibility); window.removeEventListener('online', visibility); window.removeEventListener('offline', visibility); document.removeEventListener('pointerleave', leave)
      window.removeEventListener('blur', blur); window.removeEventListener('focus', focus)
    })
    return dispose
  })
}
