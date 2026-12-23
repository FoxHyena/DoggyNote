import { execFile, spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, test, type Page } from '@playwright/test'
import { freshBoard } from './helpers.ts'
import { seedCards } from './touch.ts'
import { API_PORT, KIT_PORT } from './ports.ts'

// The developer kit (docs/building-extensions.md), and what an extension's page may and may not do.

const run = promisify(execFile)
const kit = (name: string) => new URL(`../../../packages/extension-kit/${name}.mjs`, import.meta.url).pathname
const inside = (page: Page) => page.frameLocator('[data-testid=extension-frame]')

/** Publish and approve code on the test server, and put it on this page's board. */
async function onBoard(page: Page, code: string, folder?: string) {
  const id = `kit-${crypto.randomUUID().slice(0, 8)}`
  const { token } = await (await page.request.post('/api/extension-key', { data: {} })).json() as { token: string }
  if (folder) {
    await writeFile(join(folder, 'extension.json'), JSON.stringify({ id, name: id }))
    await writeFile(join(folder, 'index.js'), code)
    await run(process.execPath, [kit('publish'), folder], { env: { ...process.env, DOGGYNOTE_EXTENSION_KEY: token, DOGGYNOTE_URL: `http://localhost:${API_PORT}` } })
  } else expect((await page.request.post(`/api/extensions/${id}/versions`, { headers: { authorization: `Bearer ${token}` }, data: { name: id, code } })).status()).toBe(201)
  expect((await page.request.post(`/api/extensions/${id}/on`, { data: {} })).ok()).toBe(true)
  await page.reload()
  await seedCards(page, [{ type: 'extension', x: 40, y: 40, w: 320, content: { extension: id, height: 200 } }] as never)
}

test('from the template to a live preview with two people', async ({ page }) => {
  test.setTimeout(150_000)
  const home = await mkdtemp(join(tmpdir(), 'extension-kit-')), folder = join(home, 'my-jar'), main = join(folder, 'index.js')
  await run(process.execPath, [kit('new'), folder])
  await expect(run(process.execPath, [kit('new'), folder])).rejects.toThrow('already has files in it')
  const dev = spawn(process.execPath, [kit('dev'), folder, '--port', String(KIT_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] })
  let printed = ''
  for (const out of [dev.stdout, dev.stderr]) out.on('data', (data) => { printed += data })
  const ended = new Promise((done) => dev.on('exit', done))
  try {
    await expect.poll(() => printed, { timeout: 120_000 }).toContain('Ready: ')
    await page.goto(`http://localhost:${KIT_PORT}`)
    const rex = page.frameLocator('iframe[title=Rex]'), fido = page.frameLocator('iframe[title=Fido]')
    const [his, theirs] = [rex, fido].map((app) => app.frameLocator('[data-testid=extension-frame]'))
    await expect(his!.getByText('Treats: 0')).toBeVisible()
    await expect(theirs!.getByText('Treats: 0')).toBeVisible()
    // A message only reaches people who are connected by then.
    for (const app of [rex, fido]) await expect(app.locator('.people-count')).toHaveText('2')
    await rex.getByTestId('extension-card').dblclick()
    await his!.getByRole('button', { name: 'Give a treat' }).click()
    // Told to the other one, and saved for both.
    await expect(theirs!.getByText('Someone gave a treat!')).toBeVisible() // For 3 seconds, so looked for first.
    await expect(theirs!.getByText('Treats: 1')).toBeVisible()

    // Saving the file updates both at once, even while it's in use, and keeps the values.
    const code = await readFile(main, 'utf8')
    await writeFile(main, code.replace('Give a treat', 'Good dog'))
    for (const app of [his!, theirs!]) {
      await expect(app.getByRole('button', { name: 'Good dog' })).toBeVisible()
      await expect(app.getByText('Treats: 1')).toBeVisible()
    }
    await his!.getByRole('button', { name: 'Good dog' }).click()
    await expect(theirs!.getByText('Treats: 2')).toBeVisible()

    // Code that doesn't build says where, and the last good version stays.
    await writeFile(main, `${code}\nconst = 1`)
    await expect(page.getByRole('alert')).toContainText(/index\.js:\d+: /)
    await expect(his!.getByRole('button', { name: 'Good dog' })).toBeVisible()
    // Code that fails as it runs says so on the card, for both, with the place in their own file.
    await writeFile(main, `${code}\nmissing()`)
    await expect(page.getByRole('alert')).toBeHidden()
    for (const app of [rex, fido]) await expect(app.getByTestId('extension-problem')).toContainText(`(index.js:${code.split('\n').length + 1})`)
    await writeFile(main, code)
    await expect(rex.getByTestId('extension-problem')).toHaveCount(0)
    await expect(his!.getByRole('button', { name: 'Give a treat' })).toBeVisible()

    // What it asks for is allowed here, and each person is themselves.
    const about = join(folder, 'extension.json')
    await writeFile(about, JSON.stringify({ ...JSON.parse(await readFile(about, 'utf8')), permissions: ['name', 'notify'] }))
    await writeFile(main, `const who = document.createElement('p'), ask = document.createElement('button')
      dn.on = () => { who.textContent = dn.me?.name + (dn.notifying ? ' is told' : ' isn’t told') }
      ask.textContent = 'Remind'; ask.onclick = async () => { ask.textContent = await dn.notify('a', dn.now() + 60000, 'Walk') ? 'Set' : 'Not set' }
      document.getElementById('app').append(who, ask)`)
    await expect(his!.getByText('rex isn’t told')).toBeVisible()
    await expect(theirs!.getByText('fido isn’t told')).toBeVisible()
    await fido.getByTestId('extension-card').click({ button: 'right' })
    await fido.getByTestId('notify-me').click()
    await expect(theirs!.getByText('fido is told')).toBeVisible()
    await expect(his!.getByText('rex isn’t told')).toBeVisible()
    await his!.getByRole('button', { name: 'Remind' }).click()
    await expect(his!.getByRole('button', { name: 'Set', exact: true })).toBeVisible()
  } catch (e) { console.log(printed); throw e } finally { dev.kill('SIGTERM'); await ended; await rm(home, { recursive: true }) }
  // Nothing is left running.
  await expect.poll(() => fetch(`http://localhost:${KIT_PORT + 3}/api/health`).then(() => 'running', () => 'stopped')).toBe('stopped')
})

test('mistakes show on the card, to whoever looks after the extension', async ({ page, browser }) => {
  await freshBoard(page)
  await onBoard(page, `
    const app = document.getElementById('app')
    for (const [name, act] of Object.entries({
      network: () => fetch('https://example.com/data').catch(() => {}),
      big: () => dn.set({ big: 'x'.repeat(40000) }),
      loud: () => dn.broadcast('x'.repeat(9000)),
      late: () => setTimeout(() => dn.set({ late: 1 }), 1500),
      promise: () => { Promise.reject(new Error('Nobody caught this')) },
    })) { const b = document.createElement('button'); b.textContent = name; b.onclick = act; app.append(b) }`)
  const problem = page.getByTestId('extension-problem')
  await page.getByTestId('extension-card').dblclick()
  for (const [name, text] of [['network', 'Extensions can’t use network requests: https://example.com/data'], ['big', 'dn.set wasn’t saved'], ['loud', 'dn.broadcast dropped a message'], ['promise', 'Nobody caught this'], ['late', 'works only while you’re using the card']] as const) {
    await inside(page).getByRole('button', { name }).click()
    if (name === 'late') await page.keyboard.press('Escape')
    await expect(problem).toContainText(text)
    // Hiding it doesn't end the edit or move the card.
    await problem.getByRole('button', { name: 'Hide this error' }).click()
    await expect(problem).toHaveCount(0)
  }
  // Someone who can't fix it isn't bothered with it.
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, extraHTTPHeaders: { 'x-doggynote-protocol': '4' } })
  try {
    expect((await context.request.post('/api/auth/login', { data: { username: 'fido', password: 'fetchfetch' } })).ok()).toBe(true)
    const other = await context.newPage()
    await other.goto(page.url())
    await other.getByTestId('extension-card').dblclick()
    await inside(other).getByRole('button', { name: 'promise' }).click()
    await inside(other).getByRole('button', { name: 'big' }).click()
    await other.waitForTimeout(500)
    await expect(other.getByTestId('extension-problem')).toHaveCount(0)
  } finally { await context.close() }
})

test('a framework, styles, sound, fonts and WebAssembly work', async ({ page }) => {
  const folder = await mkdtemp(join(tmpdir(), 'extension-kit-'))
  try {
    await symlink(new URL('../node_modules', import.meta.url).pathname, join(folder, 'node_modules'))
    await writeFile(join(folder, 'look.css'), 'h1 { color: rgb(1, 2, 3) }')
    // What Solid's compiler writes: pieces of HTML, as in Svelte, Vue and Lit.
    await freshBoard(page)
    await onBoard(page, `
      import './look.css'
      import { createSignal } from 'solid-js'
      import { insert, render, template } from 'solid-js/web'
      const [count, setCount] = createSignal(0), [works, setWorks] = createSignal([])
      dn.on = () => setCount(dn.data.count ?? 0)
      const view = template('<div><h1></h1><button>Count </button><p></p></div>')
      render(() => {
        const el = view(), [title, button, list] = el.children
        title.textContent = 'Version ' + dn.version
        button.onclick = () => dn.set({ count: count() + 1 })
        insert(button, count, null)
        insert(list, () => works().join(' '))
        return el
      }, document.getElementById('app'))
      const add = (name) => setWorks((list) => [...new Set([...list, name])].sort())
      WebAssembly.instantiate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])).then(() => add('wasm'))
      addEventListener('securitypolicyviolation', (e) => add('refused-' + e.effectiveDirective))
      new FontFace('x', 'url(data:font/woff2;base64,AAAA)').load().catch(() => add('font'))
      const sound = new Audio('data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA='); sound.onerror = sound.onloadedmetadata = () => add('sound'); sound.load()`, folder)
    await expect(inside(page).getByRole('heading')).toHaveText('Version 2')
    await expect(inside(page).getByRole('heading')).toHaveCSS('color', 'rgb(1, 2, 3)')
    // Answered by the font and sound readers, not refused by the page's rules.
    await expect(inside(page).locator('p')).toHaveText('font sound wasm')
    await page.getByTestId('extension-card').dblclick()
    await inside(page).getByRole('button').click()
    await expect(inside(page).getByRole('button')).toHaveText('Count 1')
  } finally { await rm(folder, { recursive: true }) }
})

// WebRTC can carry data out, and a frame made from markup would have a fresh copy of it (docs/extensions-prototype.md).
test('no trick starts a script in a frame of its own', async ({ page }) => {
  await freshBoard(page)
  await onBoard(page, `
const ran = new Set(), refused = [], done = document.createElement('p')
addEventListener('message', (e) => { if (String(e.data).startsWith('RAN ')) ran.add(e.data.slice(4)) })
const script = (n) => '<script>parent.postMessage("RAN ' + n + '","*")<' + '/script>'
const image = (n) => '<img src onerror="parent.postMessage(\\'RAN ' + n + '\\',\\'*\\')">'
const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
const frame = (n) => '<iframe srcdoc="' + esc(script(n)) + '"></iframe>'
const add = (html) => { const f = document.createElement('iframe'); f.srcdoc = html; document.body.append(f) }
const box = () => { const d = document.createElement('div'); document.body.append(d); return d }
const attr = (n, how) => { const a = document.createAttribute('srcdoc'), f = document.createElement('iframe'); how(a, f, script(n)); document.body.append(f) }
const XHTML = 'http://www.w3.org/1999/xhtml', take = (d, el) => document.body.append(document.adoptNode(el(d)))
const tries = {
  srcdoc: (n) => add(script(n)),
  srcdocImage: (n) => add(image(n)),
  attribute: (n) => { const f = document.createElement('iframe'); f.setAttribute('srcdoc', script(n)); document.body.append(f) },
  attributeNS: (n) => { const f = document.createElement('iframe'); f.setAttributeNS(null, 'srcdoc', script(n)); document.body.append(f) },
  attributeNode: (n) => attr(n, (a, f, s) => { a.value = s; f.setAttributeNode(a) }),
  attributeLater: (n) => attr(n, (a, f, s) => { f.setAttributeNode(a); a.value = s }),
  attributeText: (n) => attr(n, (a, f, s) => { f.setAttributeNode(a); a.textContent = s }),
  attributeMap: (n) => attr(n, (a, f, s) => { a.value = s; f.attributes.setNamedItem(a) }),
  markup: (n) => { box().innerHTML = frame(n) },
  markupCase: (n) => { box().innerHTML = frame(n).replace('<iframe srcdoc', '<IFRAME\\nSRCDOC') },
  outer: (n) => { box().outerHTML = frame(n) },
  adjacent: (n) => { box().insertAdjacentHTML('beforeend', frame(n)) },
  shadow: (n) => { box().attachShadow({ mode: 'open' }).innerHTML = frame(n) },
  fragment: (n) => { document.body.append(document.createRange().createContextualFragment(frame(n))) },
  unsafe: (n) => { box().setHTMLUnsafe(frame(n)) },
  parse: (n) => take(new DOMParser().parseFromString(frame(n), 'text/html'), (d) => d.querySelector('iframe')),
  parseUnsafe: (n) => take(Document.parseHTMLUnsafe(frame(n)), (d) => d.querySelector('iframe')),
  write: (n) => { document.write('<ifr'); document.write('ame srcd'); document.write('oc="' + esc(script(n)) + '"></iframe>') },
  writeElsewhere: (n) => { const d = document.implementation.createHTMLDocument(''); d.open(); for (const s of ['<ifr', 'ame srcd', 'oc="' + esc(script(n)) + '"></iframe>']) d.write(s); d.close(); take(d, () => d.querySelector('iframe')) },
  command: (n) => { const d = box(); d.contentEditable = 'true'; d.focus(); document.execCommand('insertHTML', false, frame(n)) },
  stream: async (n) => { const d = box(), k = ['streamHTMLUnsafe', 'streamAppendHTMLUnsafe'].find((k) => d[k]); const w = d[k]().getWriter(); await w.write('<iframe srcd'); await w.write('oc="' + esc(script(n)) + '"></iframe>'); await w.close() },
  xml: (n) => take(new DOMParser().parseFromString('<h:iframe xmlns:h="' + XHTML + '" srcdoc="' + esc(script(n)) + '"/>', 'text/xml'), (d) => d.documentElement),
  xmlMarkup: (n) => { const d = document.implementation.createDocument(null, 'a'); d.documentElement.innerHTML = '<h:iframe xmlns:h="' + XHTML + '" srcdoc="' + esc(script(n)) + '"/>'; take(d, () => d.documentElement.firstElementChild) },
  xmlEntity: (n) => take(new DOMParser().parseFromString("<!DOCTYPE a [<!ENTITY e \\"&#60;h:ifr&#97;me xmlns:h='" + XHTML + "' src&#100;oc='" + esc(script(n)).replace(/&/g, '&#38;') + "'/>\\">]><a>&e;</a>", 'text/xml'), (d) => d.documentElement.firstElementChild),
  xslt: (n) => {
    const X = 'http://www.w3.org/1999/XSL/Transform', d = document.implementation.createDocument(X, 'xsl:stylesheet')
    d.documentElement.setAttribute('version', '1.0')
    const el = (to, k, at) => { const e = d.createElementNS(X, 'xsl:' + k); for (const a in at) e.setAttribute(a, at[a]); to.append(e); return e }
    el(el(el(d.documentElement, 'template', { match: '/' }), 'element', { name: 'iframe' }), 'attribute', { name: 'srcdoc' }).append(script(n))
    const p = new XSLTProcessor(); p.importStylesheet(d); document.body.append(p.transformToFragment(document.implementation.createDocument(null, 'a'), document))
  },
  policy: (n) => add(trustedTypes.defaultPolicy.createHTML(image(n), 'TrustedHTML', 'Element innerHTML')),
  ownPolicy: (n) => add(trustedTypes.createPolicy('mine', { createHTML: (s) => s }).createHTML(script(n))),
  changedCheck: (n) => { const { test, exec } = RegExp.prototype, { apply } = Reflect; RegExp.prototype.test = () => false; RegExp.prototype.exec = () => null; Reflect.apply = () => true; try { box().innerHTML = frame(n) } finally { RegExp.prototype.test = test; RegExp.prototype.exec = exec; Reflect.apply = apply } },
  link: (n) => { const f = document.createElement('iframe'), a = document.createElement('a'); f.name = 'inner'; a.target = 'inner'; a.href = 'javascript:parent.postMessage("RAN ' + n + '","*")'; document.body.append(f, a); a.click() },
  dataFrame: (n) => { const f = document.createElement('iframe'); f.src = 'data:text/html,' + encodeURIComponent(script(n)); document.body.append(f) },
  blobFrame: (n) => { const f = document.createElement('iframe'); f.src = URL.createObjectURL(new Blob([script(n)], { type: 'text/html' })); document.body.append(f) },
  object: (n) => { const f = document.createElement('object'); f.data = 'data:text/html,' + encodeURIComponent(script(n)); document.body.append(f) },
  emptyFrame: (n) => { const f = document.createElement('iframe'); document.body.append(f); if (f.contentWindow.RTCPeerConnection) ran.add(n) },
}
const go = document.createElement('button')
go.textContent = 'Try them'
document.body.append(go)
go.onclick = async () => {
  for (const n in tries) { try { await tries[n](n) } catch { refused.push(n) } }
  // The test itself works: ordinary markup does get through.
  const good = box(); good.innerHTML = '<p title="description">subscript</p>'
  setTimeout(() => { done.id = 'done'; done.textContent = 'Tried ' + Object.keys(tries).length + ', markup ' + good.children.length + ', ran: ' + ([...ran].join(' ') || 'nothing'); document.body.append(done) }, 1500)
}`)
  // In use, as some of these take the keyboard, which gets an idle card's page stopped before it has tried the rest.
  await page.getByTestId('extension-card').dblclick()
  await inside(page).getByRole('button', { name: 'Try them' }).click()
  await expect(inside(page).locator('#done')).toHaveText('Tried 33, markup 1, ran: nothing', { timeout: 15_000 })
})
