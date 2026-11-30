import { profileName } from '@doggynote/core'
import { SheetGrip } from './SheetGrip.tsx'
import { For, Show, createEffect, createMemo, createResource, createSignal, onCleanup, onMount } from 'solid-js'
import type { Id } from '@doggynote/core'
import { boardDisplayTitle } from '@doggynote/theme'
import { ApiError, api } from '../state/api.ts'
import { canManageBoard, refreshAccess, boardPermissions } from '../state/access.ts'
import { syncNow } from '../state/sync.ts'
import * as doc from '../state/doc.ts'
import { Icon } from './icons.tsx'
import { agentDialogKeys } from './agentDialog.ts'
import './sharing.css'

type Share = { token: string; boardId: Id; includeChildren: boolean; permission: 'view' | 'edit'; createdAt: number; expiresAt: number | null; allowSignup: boolean; scopeVersion: number }
type Member = { id: string; userId: string; username: string; displayName?: string | null; permission: 'view' | 'edit'; viaLink: boolean }
type Sharing = { shares: Share[]; members: Member[]; ownerId: string | null; legacy: boolean }
export const shareUrl = (token: string, permission: 'view' | 'edit' = 'view') => {
  const base = (import.meta.env.VITE_API_BASE as string | undefined) || location.origin
  return `${base}/${permission === 'edit' ? 'join' : 's'}/${token}`
}
export function ShareButton(props: { boardId: Id }) {
  const [open, setOpen] = createSignal(false)
  let root!: HTMLDivElement
  let trigger!: HTMLButtonElement
  const close = (restoreFocus = true) => { setOpen(false); if (restoreFocus) queueMicrotask(() => trigger?.isConnected && trigger.focus()) }
  onMount(() => {
    const outside = (event: PointerEvent) => { if (open() && !root.contains(event.target as Node)) close(false) }
    window.addEventListener('pointerdown', outside)
    onCleanup(() => window.removeEventListener('pointerdown', outside))
  })
  return <Show when={canManageBoard(props.boardId)}>
    <div class="zoom" ref={root}><button ref={trigger} class="icon-btn" data-testid="share" aria-label="Share board" aria-haspopup="dialog" aria-expanded={open()} onClick={() => open() ? close() : setOpen(true)}><Icon name="share" /><span class="icon-btn-label">Share</span></button>
      <Show when={open()}><SharePanel boardId={props.boardId} onClose={() => close()} /></Show>
    </div>
  </Show>
}
function SharePanel(props: { boardId: Id; onClose: () => void }) {
  const [list, { refetch }] = createResource(() => props.boardId, async (id) => {
    await syncNow()
    return api<Sharing>(`/api/shares?boardId=${encodeURIComponent(id)}`)
  })
  const sharing = () => list.error ? undefined : list()
  const [now, setNow] = createSignal(Date.now())
  createEffect(() => {
    const time = now()
    const expiries = (sharing()?.shares ?? []).flatMap(s => s.expiresAt && s.expiresAt > time ? [s.expiresAt] : [])
    if (!expiries.length) return
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, Math.min(...expiries) - Date.now()))
    onCleanup(() => clearTimeout(timer))
  })
  const people = createMemo(() => {
    const members = new Map<string, Member>()
    for (const grant of sharing()?.members ?? []) {
      const previous = members.get(grant.userId)
      if (!previous || grant.permission === 'edit') members.set(grant.userId, grant)
    }
    return [...members.values()]
  })
  const [permission, setPermission] = createSignal<'view' | 'edit'>('view')
  const [includeChildren, setIncludeChildren] = createSignal(true)
  const [allowSignup, setAllowSignup] = createSignal(false)
  const [username, setUsername] = createSignal('')
  const [error, setError] = createSignal<string | null>(null)
  const [copied, setCopied] = createSignal<string | null>(null)
  const [busy, setBusy] = createSignal(false)
  const invitingPerson = () => !!username().trim()
  const parent = () => boardPermissions().find((b) => b.id === props.boardId)?.parentId
  let panel!: HTMLDivElement
  onMount(() => {
    const position = () => {
      const anchor = panel.parentElement!.getBoundingClientRect()
      const width = panel.getBoundingClientRect().width
      const top = Math.min(anchor.bottom + 4, window.innerHeight - 120)
      panel.style.position = 'fixed'
      panel.style.left = `${Math.max(12, Math.min(anchor.right - width, window.innerWidth - width - 12))}px`
      panel.style.top = `${Math.max(12, top)}px`
      panel.style.right = 'auto'
      panel.style.maxHeight = `${window.innerHeight - Math.max(12, top) - 12}px`
    }
    position()
    panel.querySelector<HTMLButtonElement>('button')?.focus()
    window.addEventListener('resize', position)
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); props.onClose() } }
    window.addEventListener('keydown', escape, true)
    onCleanup(() => { window.removeEventListener('keydown', escape, true); window.removeEventListener('resize', position) })
  })
  async function action(fn: () => Promise<unknown>) {
    if (busy()) return
    setBusy(true); setError(null)
    try { await fn(); await refreshAccess(); await refetch() }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Could not reach the server. Check your connection and try again.') }
    finally { setBusy(false) }
  }
  async function create(settings = { includeChildren: includeChildren(), permission: permission(), allowSignup: allowSignup() }) {
    await action(async () => {
      await syncNow()
      await api('/api/shares', { method: 'POST', json: { boardId: props.boardId, includeChildren: settings.includeChildren, permission: settings.permission, allowSignup: settings.allowSignup } })
    })
  }
  async function addMember(e: SubmitEvent) {
    e.preventDefault()
    await action(async () => { await api(`/api/boards/${encodeURIComponent(props.boardId)}/members`, { method: 'POST', json: { username: username().trim(), permission: permission(), includeChildren: includeChildren() } }); setUsername('') })
  }
  async function copy(s: Share) {
    try { await navigator.clipboard.writeText(shareUrl(s.token, s.permission)); setCopied(s.token); setTimeout(() => setCopied(null), 1500) }
    catch { setError('Copy failed. Select the link and copy it.') }
  }
  return <div ref={panel} class="menu share-panel" data-testid="share-panel" role="dialog" aria-label="Board sharing" onKeyDown={agentDialogKeys}><SheetGrip onDismiss={props.onClose} />
    <div class="share-head"><strong>Share board</strong><button class="icon-btn" aria-label="Close sharing" onClick={props.onClose}><Icon size={16} name="close" /></button></div>
    <div class="share-content">
      <Show when={sharing()?.legacy}><p class="share-sub">Shared space members already have editing access. Admins manage its invitations.</p></Show>
      <Show when={sharing() && parent() && parent() !== `home:${sharing()?.ownerId}`}><p class="share-sub">People with inherited access from “{boardDisplayTitle(doc.getBoard(parent()), 'the parent board')}” keep that access. Manage it on the parent board.</p></Show>
      <section class="share-section" aria-label="New invitation settings">
        <label class="share-permission-field"><span>New invitation access</span>
          <span class="share-permission-select">
            <select aria-label="Invitation permission" data-testid="invitation-permission" value={permission()} onChange={(e) => setPermission(e.currentTarget.value as 'view' | 'edit')}><option value="view">View only</option><option value="edit">Can edit</option></select>
            <Icon size={16} name="chevronDown" />
          </span>
        </label>
        <label class="check"><input type="checkbox" data-testid="include-children" checked={includeChildren()} onChange={(e) => setIncludeChildren(e.currentTarget.checked)} />Include boards inside this one</label>
      </section>
      <section class="share-section" aria-label="Invite by username">
        <strong>Invite by username</strong>
        <form class="share-user-form" onSubmit={addMember} data-testid="share-member-form">
          <input aria-label="Username to invite" placeholder="Username" value={username()} required minLength={2} maxLength={32} onInput={(e) => setUsername(e.currentTarget.value)} />
          <button class={invitingPerson() ? 'primary-btn' : 'bar-btn'} type="submit" disabled={busy()}>Invite</button>
        </form>
      </section>
      <section class="share-section" aria-label="Invite by link">
        <strong>Invite by link</strong>
        <p class="share-sub">{permission() === 'view' ? 'Anyone with this link can look without signing in.' : 'Sign-in required. Accept within 7 days; access continues until removed.'}</p>
        <Show when={permission() === 'edit'}><label class="check"><input type="checkbox" data-testid="share-allow-signup" checked={allowSignup()} onChange={(e) => setAllowSignup(e.currentTarget.checked)} />Allow new accounts through this link</label></Show>
        <button class={invitingPerson() ? 'bar-btn' : 'primary-btn'} data-testid="create-share" disabled={busy()} onClick={() => void create()}>{busy() ? 'Saving…' : sharing()?.shares.length ? 'New link' : 'Create link'}</button>
      </section>
      <Show when={error() || list.error}><p class="form-error" role="alert">{error() || (list.error instanceof ApiError ? list.error.message : 'Could not load sharing. Try again when online.')}</p><Show when={list.error}><button class="bar-btn" onClick={() => void refetch()}>Retry loading sharing</button></Show></Show>
      <Show when={list.loading}><p class="share-sub" role="status">Loading sharing…</p></Show>
      <Show when={sharing()?.members.length}>
        <section class="share-section share-existing" aria-label="People with access">
          <strong>People with access</strong>
          <ul class="share-members"><For each={people()}>{(m) => <li data-testid="share-member"><span>{profileName(m)}<br /><small>@{m.username}</small><br /><small>{m.permission === 'edit' ? 'Can edit' : 'View only'}{m.viaLink ? ' · via invitation link' : ''}</small></span><button class="bar-btn" disabled={busy()} aria-label={`Remove access for ${profileName(m)} (@${m.username})`} onClick={() => void action(() => api(`/api/boards/${encodeURIComponent(props.boardId)}/people/${encodeURIComponent(m.userId)}`, { method: 'DELETE' }))}>Remove</button></li>}</For></ul>
        </section>
      </Show>
      <Show when={sharing()?.shares.length}>
        <section class="share-section share-existing" aria-label="Existing links">
          <strong>Existing links</strong>
          <ul class="share-list"><For each={sharing()?.shares ?? []}>{(s) => <li data-testid="share-link">
            <input class="share-url" readonly aria-label={`${s.permission === 'edit' ? 'Editing' : 'View-only'} link`} value={shareUrl(s.token, s.permission)} data-testid="share-url" onFocus={(e) => e.currentTarget.select()} />
            <div class="share-actions"><span class="share-meta">{s.permission === 'edit' ? 'Can edit' : 'View only'} · {s.includeChildren ? 'with inner boards' : 'this board only'}</span><Show when={!s.expiresAt || s.expiresAt > now()} fallback={<button class="bar-btn" disabled={busy()} onClick={() => void create(s)}>Create new invitation</button>}><button class="bar-btn" onClick={() => void copy(s)}>{copied() === s.token ? 'Copied!' : 'Copy'}</button></Show><button class="bar-btn" data-testid="revoke-share" disabled={busy()} onClick={() => void action(() => s.permission === 'edit' ? api(`/api/shares/${encodeURIComponent(s.token)}/close`, { method: 'POST', json: {} }) : api(`/api/shares/${encodeURIComponent(s.token)}`, { method: 'DELETE' }))}>{s.permission === 'edit' ? 'Stop new joins' : 'Turn off public link'}</button></div>
            <Show when={s.expiresAt}><span class="share-expiry">{s.expiresAt! <= now() ? 'Expired for new recipients' : `Accept by ${new Date(s.expiresAt!).toLocaleDateString()}`}{s.allowSignup ? ' · Account creation allowed' : ''}</span></Show>
            <Show when={s.permission === 'view' && s.scopeVersion === 0}><p class="share-sub">Legacy link: includes referenced boards. Create a new link to share only this board and its nested boards.</p></Show>
          </li>}</For></ul>
          <Show when={sharing()?.shares.some(link => link.permission === 'edit')}><p class="share-sub">People who already joined keep their access. To remove someone, use People with access.</p></Show>
        </section>
      </Show>
    </div>
  </div>
}
