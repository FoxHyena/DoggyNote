import { For, Show, createSignal, onCleanup, onMount } from 'solid-js'
import { api, API_BASE, GUIDES_URL } from '../state/api.ts'
import { user } from '../state/session.ts'
import { loadPublished, published, type PublishedExtension } from '../state/extensionFrames.ts'
import { installModalKeys } from './agentDialog.ts'
import { Icon } from './icons.tsx'
import { SheetGrip } from './SheetGrip.tsx'
import './agents.css'

/** Said to the admin who allows it, so in terms of what it means for people. */
const ASKS = { name: 'see the name of whoever is using it', notify: 'send notifications to people who choose “Notify me” on a card' } as const
const inWords = (list: readonly (keyof typeof ASKS)[]) => list.map((p) => ASKS[p]).join(', and ')
const day = (at: number) => new Date(at).toLocaleDateString()
const when = (at: number) => new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** Extensions this person publishes, and for an admin everyone's: approve, turn off, go back a version. */
export function Extensions(props: { onClose: () => void }) {
  const [error, setError] = createSignal(''), [busy, setBusy] = createSignal(false)
  const [secret, setSecret] = createSignal(''), [copied, setCopied] = createSignal(false)
  let scope!: HTMLElement, close!: HTMLButtonElement
  const admin = () => !!user()?.isAdmin
  const list = () => published()?.extensions.filter((e) => e.state) ?? []
  const key = () => published()?.key
  async function run(change?: () => Promise<unknown>) {
    setBusy(true); setError('')
    try { await change?.(); await loadPublished() }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not update extensions') }
    finally { setBusy(false) }
  }
  onMount(() => { close.focus(); onCleanup(installModalKeys(scope, props.onClose, close)); void run() })
  const post = (path: string, json: object = {}) => run(() => api(`/api/extensions/${path}`, { method: 'POST', json }))
  const makeKey = () => run(async () => { setSecret((await api<{ token: string }>('/api/extension-key', { method: 'POST', json: {} })).token); setCopied(false) })
  /** Asked for by the live version, and not allowed yet. */
  const wants = (e: PublishedExtension) => (e.asks ?? []).filter((p) => !e.allowed?.includes(p))
  const status = (e: PublishedExtension) => e.state === 'waiting' ? admin() ? 'Waiting for your approval' : 'Waiting for an admin to approve it' : e.state === 'off' ? 'Turned off' : `Version ${e.version} is live`

  return <div class="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && props.onClose()}>
    <section ref={scope} class="dialog agents-dialog" role="dialog" aria-modal="true" aria-labelledby="extensions-title" data-testid="extensions" onKeyDown={(e) => e.stopPropagation()}><SheetGrip onDismiss={props.onClose} />
      <div class="agents-heading"><h2 id="extensions-title">Extensions</h2><button ref={close} class="icon-btn" aria-label="Close" onClick={props.onClose}><Icon name="close" /></button></div>
      <p>Small apps that run inside a card. An admin approves each one once; new versions then go live by themselves.</p>
      <Show when={error()}><p role="alert" class="form-error">{error()}</p></Show>
      <Show when={list().length} fallback={<p class="agents-hint">Nothing published yet.</p>}>
        <For each={list()}>{(e) => <div class="agents-connection" data-testid={`extension-${e.id}`}>
          <div><strong>{e.name}</strong><small>{status(e)} · {e.mine ? 'yours' : e.owner ? `by @${e.owner}` : 'its owner has left'}</small>
            <Show when={e.asks?.length}><small data-testid="extension-asks">{wants(e).length ? `Asks to ${inWords(wants(e))}${e.state === 'waiting' ? '' : admin() ? '. It runs without this until you allow it' : '. It runs without this until an admin allows it'}.` : `Can ${inWords(e.asks!)}.`}</small></Show>
            <Show when={(e.versions?.length ?? 0) > 1}>
              <select class="extension-version" aria-label={`Live version of ${e.name}`} disabled={busy()} onChange={async (ev) => { const menu = ev.currentTarget; await post(`${e.id}/live`, { version: Number(menu.value) }); menu.value = String(e.version) }}>
                <For each={e.versions}>{(v) => <option value={v.version} selected={v.version === e.version}>{`Version ${v.version} · ${when(v.createdAt)}`}</option>}</For>
              </select>
            </Show>
          </div>
          <Show when={admin()}>
            <Show when={e.state === 'on' && wants(e).length}><button class="primary-btn" disabled={busy()} onClick={() => void post(`${e.id}/on`, { allow: e.asks! })}>Allow</button></Show>
            <button class={e.state === 'waiting' ? 'primary-btn' : 'bar-btn'} disabled={busy()} onClick={() => void post(`${e.id}/${e.state === 'on' ? 'off' : 'on'}`, e.state === 'waiting' ? { allow: e.asks ?? [] } : {})}>{e.state === 'waiting' ? 'Approve' : e.state === 'off' ? 'Turn on' : 'Turn off'}</button>
          </Show>
        </div>}</For>
      </Show>
      <h3>Publish your own</h3>
      <Show when={secret()} fallback={<div class="agents-connection">
        <div><strong>Publish key</strong><small>{key() ? `Made ${day(key()!.createdAt)}, works until ${day(key()!.expiresAt)}${key()!.lastUsedAt ? `, last used ${day(key()!.lastUsedAt!)}` : ''}` : 'Lets the publish command add your extensions, and nothing else'}</small></div>
        <Show when={key()}><button class="bar-btn" disabled={busy()} onClick={() => void run(() => api('/api/extension-key', { method: 'DELETE' }))}>Remove</button></Show>
        <button class="bar-btn" disabled={busy()} onClick={() => void makeKey()}>{key() ? 'Replace' : 'Make a key'}</button>
      </div>}>
        <div class="agents-secret">
          <strong>Copy your publish key</strong><p>It’s shown once. Anyone who has it can publish as you.</p>
          <textarea readOnly aria-label="Publish key" value={secret()} rows={2} ref={(el) => queueMicrotask(() => { el.focus(); el.select() })} />
          <button class="primary-btn" onClick={async () => { try { await navigator.clipboard.writeText(secret()); setCopied(true) } catch { setError('Select and copy the key above.') } }}>{copied() ? 'Copied' : 'Copy key'}</button>
          <button class="menu-item" onClick={() => setSecret('')}>Done</button>
        </div>
      </Show>
      <details class="agents-setup"><summary>How to publish</summary><p>From the DoggyNote folder, with your key in <code>DOGGYNOTE_EXTENSION_KEY</code>:</p><pre>{`${API_BASE || location.origin}` === 'https://notepad.dog' ? 'pnpm extension:publish path/to/extension' : `DOGGYNOTE_URL=${API_BASE || location.origin} pnpm extension:publish path/to/extension`}</pre><p><a href={`${GUIDES_URL}/publish-an-extension`} target="_blank" rel="noopener">Read the guide to publishing</a></p></details>
    </section>
  </div>
}
