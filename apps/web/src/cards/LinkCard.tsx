import { Show, createSignal, onMount } from 'solid-js'
import { refreshConvention } from '../state/conventions.ts'
import { conventionContent, conventionId, readEdition, safeHref, type Card } from '@doggynote/core'
import { COPY } from '@doggynote/theme'
import * as doc from '../state/doc.ts'
import { editIsNewCard, endEdit, onEndEdit } from '../state/ui.ts'
import { proxiedImage, retryEmptyPreview, unfurl } from '../state/unfurl.ts'
import type { CardProps } from '../canvas/CardView.tsx'

onEndEdit((id) => {
  const c = doc.getCard(id) as Card<'link'> | undefined
  if (c?.type !== 'link') return
  const raw = c.content.url.trim()
  const href = safeHref(raw) ?? safeHref(`https://${raw}`)
  if (!href) {
    if (editIsNewCard()) doc.discardNew(id)
    return
  }
  const event = conventionId(href)
  if (event) {
    if (!c.content.siteName || conventionId(c.content.url) !== event || c.content.status !== 'ok') {
      doc.transient(id, { content: conventionContent(event) } as Partial<Card>)
      queueMicrotask(() => void refreshConvention(id).catch(() => {}))
    }
    return
  }
  if (href !== c.content.url || c.content.status !== 'ok') {
    doc.transient(id, { content: { url: href, status: 'pending' } } as Partial<Card>)
    queueMicrotask(() => void unfurl(id))
  }
})

const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/**
 * The preview image, whole. Hot-linked first; if the site won't serve it to us,
 * fetched through the Worker. If that fails too, there's no image at all
 * (never a broken-image box).
 */
function LinkImage(props: { url: string }) {
  const [src, setSrc] = createSignal<string | null>(props.url)
  const [via, setVia] = createSignal<'direct' | 'proxy'>('direct')
  const onError = async () => {
    setSrc(null)
    if (via() === 'proxy') return
    setVia('proxy')
    setSrc(await proxiedImage(props.url))
  }
  return (
    <Show when={src()}>
      {(s) => (
        <img
          class="link-image"
          data-testid="link-image"
          data-via={via()}
          src={s()}
          alt=""
          draggable={false}
          loading="lazy"
          referrerpolicy="no-referrer"
          onError={() => void onError()}
        />
      )}
    </Show>
  )
}

export function LinkCard(props: CardProps<'link'>) {
  const c = () => props.card.content
  const edition = () => { const e = readEdition(c().edition); return e?.id === conventionId(c().url) ? e : null }
  const [status, setStatus] = createSignal('')
  const [detailsAvailable, setDetailsAvailable] = createSignal(true)
  const [refreshing, setRefreshing] = createSignal(false)
  async function refresh() {
    setRefreshing(true)
    try { setStatus(await refreshConvention(props.card.id) ? '' : 'Saved as a source link.') }
    catch { setStatus('Refresh unavailable. Try again later.') }
    finally { setRefreshing(false) }
  }
  onMount(() => {
    if (props.readOnly || !c().url) return
    if (conventionId(c().url)) { if (!edition()) void refreshConvention(props.card.id).then(setDetailsAvailable).catch(() => {}); return }
    if (c().status === 'pending') void unfurl(props.card.id)
    else if (c().status === 'ok' && !c().title && !c().image) retryEmptyPreview(props.card.id)
  })

  return (
    <Show when={!props.lod} fallback={<div class="lod-box" style={{ height: `${Math.max(24, props.card.h - 24)}px` }} />}>
      <Show
        when={!props.editing}
        fallback={
          <input
            ref={(el) => onMount(() => el.focus())}
            class="link-input"
            data-testid="link-input"
            placeholder="Paste a link…"
            value={c().url}
            onInput={(e) => doc.transient(props.card.id, { content: { url: e.currentTarget.value, status: 'pending' } } as Partial<Card>)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === 'Escape') {
                e.preventDefault()
                endEdit()
              }
            }}
          />
        }
      >
        <div class="link-card" data-status={c().status}>
          <Show when={c().image && safeHref(c().image)} keyed>
            {(url) => <LinkImage url={url} />}
          </Show>
          <div class="link-body">
            <a class="link-title" href={safeHref(c().url) ?? '#'} target="_blank" rel="noopener noreferrer" data-nodrag data-testid="link-title">
              {c().status === 'pending' && !c().title ? COPY.loading : c().title || host(c().url)}
            </a>
            <Show when={c().description}>
              <p class="link-desc">{c().description}</p>
            </Show>
            <Show when={edition()}>{event => <>
              <div>{event().startDate}{event().endDate !== event().startDate && ` – ${event().endDate}`}</div>
              <Show when={event().canceled}><strong>Canceled</strong></Show>
              <Show when={event().venue || event().address}><div>{[event().venue, event().address].filter(Boolean).join(' · ')}</div></Show>
              <Show when={event().officialUrl}>{url => <a href={url()} target="_blank" rel="noopener noreferrer" data-nodrag>Organizer website</a>}</Show>
            </>}</Show>
            <Show when={edition() && typeof c().checkedAt === 'number'}><small>Checked {new Date(c().checkedAt!).toLocaleDateString()}</small></Show>
            <Show when={conventionId(c().url) && detailsAvailable() && !props.readOnly}><div class="convention-actions">
              <button class="bar-btn" data-nodrag disabled={refreshing()} onClick={() => void refresh()}>Refresh details</button>
              <Show when={status()}><small role="status">{status()}</small></Show>
            </div></Show>
            <div class="link-host">{c().siteName || host(c().url)}</div>
          </div>
        </div>
      </Show>
    </Show>
  )
}
