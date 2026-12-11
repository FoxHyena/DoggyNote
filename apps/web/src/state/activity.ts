// Background polls are only a backstop for live updates, and every one costs D1
// reads on the server. A desktop window left open behind others stays "visible",
// so visibility alone let an idle app poll all day. Polls now also stop once the
// window is unfocused and untouched for a while; each poller's focus listener
// refreshes straight away when the person comes back.
export const IDLE_MS = 5 * 60_000

let lastActive = Date.now()
const mark = () => { lastActive = Date.now() }
if (typeof window !== 'undefined') {
  for (const type of ['focus', 'pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) window.addEventListener(type, mark, { capture: true, passive: true })
}

export function shouldPoll(now = Date.now()): boolean {
  if (typeof document === 'undefined') return true
  if (document.visibilityState !== 'visible') return false
  return document.hasFocus() || now - lastActive < IDLE_MS
}
