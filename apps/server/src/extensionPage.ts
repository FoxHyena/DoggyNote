// The page an extension runs in, and serving it. Used by the Worker with an address of its own
// (extensionHost.ts), so nothing here may touch the database, sessions or boards.

/**
 * The page is untrusted. `sandbox` without allow-same-origin gives it an origin of its
 * own even when opened directly, so it has no cookies or storage; default-src 'none'
 * leaves it nothing to call.
 */
export const FRAME_CSP = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'; webrtc 'block'; require-trusted-types-for 'script'; trusted-types 'none'"

/**
 * What a starter kit would provide.
 *  - dn.set({ name: value }, summary): save values. Each is kept and shared on its own, so save together
 *    (as one value) whatever must change together. null or undefined removes one.
 *  - dn.broadcast(message): tell everyone else with this card open, now. Never saved. dn.onMessage gets theirs.
 *  - dn.now(): the time, the same for everyone.
 * It also does the handshake, theme colours, Escape, pinch, and where the focused field is.
 */
const BRIDGE = `
// Sent before the card has answered: kept until it does.
const early = []
// What this page set and the card hasn't confirmed yet. Shown over whatever arrives meanwhile, or quick presses would be counted from an old value.
const own = new Map()
let sets = 0
const put = (k, v) => { if (v === null) delete dn.data[k]; else dn.data[k] = v }
const dn = {
  data: {}, active: false, clock: 0, on: () => {}, onMessage: () => {}, send: (m) => { early.push(m) },
  now: () => Date.now() + dn.clock,
  set(values, summary) {
    const data = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v ?? null])), n = ++sets
    dn.send({ type: 'set', data, summary, n })
    for (const [k, v] of Object.entries(data)) { own.set(k, { n, v }); put(k, v) }
    dn.on()
  },
  broadcast: (data) => dn.send({ type: 'live', data }),
}
addEventListener('message', (e) => {
  if (e.source !== parent || e.data?.dn !== 'init' || !e.ports[0]) return
  const port = e.ports[0]
  dn.send = (m) => port.postMessage(m)
  for (const m of early.splice(0)) dn.send(m)
  const take = (m) => {
    if ('live' in m) return dn.onMessage(m.live, m.from)
    if ('clock' in m) dn.clock = m.clock
    if (m.theme) for (const [k, v] of Object.entries(m.theme)) document.documentElement.style.setProperty('--' + k, v)
    if ('data' in m) {
      dn.data = m.data
      for (const [k, { n, v }] of own) { if (n <= (m.seen ?? Infinity)) own.delete(k); else put(k, v) }
    }
    if ('active' in m) dn.active = m.active
    dn.on()
  }
  port.onmessage = (e) => take(e.data)
  take(e.data)
})
// Leave the field first, so a page that saves on change still can.
addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); document.activeElement?.blur(); dn.send({ type: 'exit' }) } })
// A pinch in the frame would zoom the whole browser page: hand it to the board.
addEventListener('wheel', (e) => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); dn.send({ type: 'zoom', dy: e.deltaY, x: e.clientX, y: e.clientY }) } }, { passive: false })
// Safari and the Mac app send these for a trackpad pinch instead. Same units as the wheel: the board zooms by exp(-dy / 100).
let scale = 1
for (const type of ['gesturestart', 'gesturechange']) addEventListener(type, (e) => {
  e.preventDefault()
  if (type === 'gesturechange' && e.scale > 0) dn.send({ type: 'zoom', dy: -100 * Math.log(e.scale / scale), x: e.clientX, y: e.clientY })
  scale = e.scale || 1
}, { passive: false })
// The board can't see a caret in here. Say where the field is, so it can keep it above a phone's keyboard.
const field = () => {
  const el = document.activeElement, r = el?.matches('input, textarea, select, [contenteditable]') && el.getBoundingClientRect()
  dn.send({ type: 'field', top: r ? r.top : null, bottom: r ? r.bottom : null })
}
addEventListener('focusin', field)
addEventListener('focusout', field)
addEventListener('input', field)
`
/** Last, once the extension's own code has run and is listening. */
const READY = `parent.postMessage({ dn: 'ready' }, '*')`
/**
 * CSP can't stop WebRTC in every browser, and it can carry data out. Remove it before the
 * page's own code runs. A child frame brings a fresh copy, so this alone is not enough (see the doc).
 */
const GUARD = `(() => {
  for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'WebTransport']) { try { delete window[k] } catch {} Object.defineProperty(window, k, { value: undefined, writable: false, configurable: false }) }
})()`

export const page = (body: string, script: string, code = '') => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>html,body{margin:0;height:100%}body{box-sizing:border-box;padding:12px;font:14px system-ui;color:var(--text);background:var(--panel)}button,input{font:inherit}pre{font-size:11px;white-space:pre-wrap;margin:0}</style><script>${GUARD}</script></head>
<body>${body}<script>${BRIDGE}</script>${code || `<script>${script}</script>`}<script>${READY}</script></body></html>`

export const codeKey = (id: string, hash: string) => `extensions/${id}/${hash}.js`
/** Exists only while the extension is approved and on. */
export const onKey = (id: string) => `extensions/${id}/on`

/** `…/x/<id>/<hash>` is the page, `…/x/<id>/<hash>.js` its code. Nothing else in the bucket can be reached. */
export async function serveExtension(bucket: Pick<R2Bucket, 'get' | 'head'>, url: URL): Promise<Response> {
  const gone = () => new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store', 'content-type': 'text/plain' } })
  // The whole path: it goes into the page's own rules below, where anything extra could change them. (Test servers add /api.)
  const m = /^(?:\/api)?\/x\/([a-z][a-z0-9-]{1,39})\/([0-9a-f]{64})(\.js)?$/.exec(url.pathname)
  if (!m) return gone()
  const [, id, hash, js] = m as unknown as [string, string, string, string | undefined]
  const safe = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' }
  if (js) {
    const file = await bucket.get(codeKey(id, hash))
    // The address is the code's own hash, so it never changes. The page decides whether it runs.
    return file ? new Response(file.body, { headers: { ...safe, 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=31536000, immutable' } }) : gone()
  }
  if (!await bucket.head(onKey(id))) return gone()
  const code = `${url.origin}${url.pathname}.js`
  return new Response(page('<main id="app"></main>', '', `<script src="${hash}.js"></script>`), {
    headers: { ...safe, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': FRAME_CSP.replace("script-src 'unsafe-inline'", `script-src 'unsafe-inline' ${code}`) },
  })
}
