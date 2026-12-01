import './ui/canvas-entry.css'
import { Match, Switch, createSignal, onCleanup, onMount } from 'solid-js'
import { DEFAULT_SIZE, smartUrl, newId, safeHref, type Card } from '@doggynote/core'
import { BoardIconSvg } from './ui/icons.tsx'
import { COPY } from '@doggynote/theme'
import { PUSH_CHUNK } from './state/pushBudget.ts'
import { api } from './state/api.ts'
import { checkSession, user } from './state/session.ts'
import { processImage } from '@doggynote/browser-images'
import { isTauri } from './state/platform.ts'
import { createTheme } from './theme.ts'
import { IMAGE_TYPES } from './canvas/paste.ts'

// Quick capture (#/capture): a tiny window that drops a note, link or image
// into your Inbox. The Mac app opens it with ⌃⌥Space from anywhere. It
// writes straight to the server (no local board state), then tells the main
// window to sync.

async function hideWindow() {
  if (!isTauri) return
  const { getCurrentWindow } = await import('@tauri-apps/api/window')
  await getCurrentWindow().hide()
}

async function notifyMain() {
  if (!isTauri) return
  const { emit } = await import('@tauri-apps/api/event')
  await emit('toybox-captured')
}

function baseCard(type: Card['type'], toybox: string, content: unknown, extra: Partial<Card> = {}): Card {
  return {
    id: newId(),
    kind: 'card',
    type,
    boardId: toybox,
    x: 0,
    y: 0,
    w: DEFAULT_SIZE[type].w,
    h: DEFAULT_SIZE[type].h,
    z: 1,
    color: 'none',
    columnId: null,
    order: 0,
    content,
    createdAt: Date.now(),
    ...extra,
  } as Card
}

export function Capture() {
  createTheme()
  const [state, setState] = createSignal<'checking' | 'anon' | 'ready' | 'saving' | 'saved' | 'error'>('checking')
  const [message, setMessage] = createSignal('')
  const [text, setText] = createSignal('')
  type Photo = { file: File; assetId: string; prepared?: Awaited<ReturnType<typeof processImage>>; card?: Card; uploaded: number }
  const [photos, setPhotos] = createSignal<Photo[]>([])
  let owner: string | undefined
  let textAttempt: { text: string; card: Card } | undefined
  let input!: HTMLTextAreaElement
  let hideTimer: ReturnType<typeof setTimeout> | undefined

  async function refresh() {
    const session = await checkSession()
    const next = session === 'anon' ? undefined : user()?.id
    if (owner !== next) {
      clearTimeout(hideTimer)
      textAttempt = undefined
      setPhotos([]); setText(''); setMessage('')
      owner = next
      setState(next ? 'ready' : 'anon')
    } else if (!next) setState('anon')
    queueMicrotask(() => input?.focus())
  }

  onMount(() => {
    void refresh()
    const focus = () => void refresh()
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); void hideWindow() }
    }
    window.addEventListener('focus', focus)
    window.addEventListener('keydown', escape)
    onCleanup(() => {
      clearTimeout(hideTimer)
      window.removeEventListener('focus', focus)
      window.removeEventListener('keydown', escape)
    })
  })

  async function send(cards: Card[], expectedOwner: string) {
    if (owner !== expectedOwner) throw new Error('Sign in again before saving.')
    const changes = cards.map(c => ({ id: c.id, patch: c }))
    for (let offset = 0; offset < changes.length; offset += PUSH_CHUNK) {
      if (owner !== expectedOwner) throw new Error('Sign in again before saving.')
      await api('/api/inbox/capture', {
        account: expectedOwner, method: 'POST', signal: AbortSignal.timeout(30_000),
        json: { changes: changes.slice(offset, offset + PUSH_CHUNK) },
      })
    }
    void notifyMain().catch(() => {}) // The main window also polls.
  }

  function saved() {
    setState('saved')
    clearTimeout(hideTimer)
    hideTimer = setTimeout(() => {
      if (state() !== 'saved') return
      setState('ready')
      if (!text() && !photos().length) void hideWindow()
    }, 700)
  }

  async function saveText() {
    const t = text().trim()
    const account = owner
    if (!t || !account || state() === 'saving') return
    // A lost response can leave the submitted card already in the Inbox.
    if (textAttempt?.text !== t) {
      const href = safeHref(t)
      const isUrl = !!href && !/\s/.test(t)
      const inbox = `toybox:${account}`
      const smart = isUrl ? smartUrl(href) : null
      const card = smart ? baseCard(smart.type, inbox, smart.content)
        : isUrl ? baseCard('link', inbox, { url: href, status: 'pending' })
        : baseCard('note', inbox, { md: t })
      textAttempt = { text: t, card }
    }
    const attempt = textAttempt
    setState('saving')
    try {
      await send([attempt.card], account)
      if (textAttempt !== attempt) return
      textAttempt = undefined
      setText('')
      saved()
    } catch (error) {
      if (textAttempt !== attempt) return
      setMessage(error instanceof Error ? error.message : 'Could not save. Try again.')
      setState('error')
    }
  }

  async function savePhotos() {
    const batch = photos(), account = owner
    if (!batch.length || !account || state() === 'saving') return
    setState('saving')
    let current = ''
    try {
      const cards: Card[] = []
      for (const photo of batch) {
        if (photo.card) { cards.push(photo.card); continue }
        current = photo.file.name || 'Pasted image'
        const img = photo.prepared ??= await processImage(photo.file)
        while (photo.uploaded < img.renditions.length) {
          if (owner !== account) return
          const { size, blob } = img.renditions[photo.uploaded]!
          await api(`/api/assets/${photo.assetId}/${size}`, { account, method: 'PUT', signal: AbortSignal.timeout(30_000), body: blob, headers: { 'content-type': blob.type } })
          photo.uploaded++
        }
        const w = Math.min(DEFAULT_SIZE.image.w, img.width)
        cards.push(photo.card = baseCard('image', `toybox:${account}`, { assetId: photo.assetId, width: img.width, height: img.height, sizes: img.renditions.map(r => r.size) }, { w, h: Math.round(w * img.height / img.width) }))
        photo.prepared = undefined
      }
      current = ''
      await send(cards, account)
      if (owner !== account) return
      setPhotos([])
      saved()
    } catch (error) {
      if (owner !== account) return
      setMessage(`Could not save ${current || 'the images'}. ${error instanceof Error ? error.message : 'Try again.'}`)
      setState('error')
    }
  }

  function onPaste(e: ClipboardEvent) {
    const images = [...(e.clipboardData?.files ?? [])].filter(f => IMAGE_TYPES.test(f.type))
    if (!images.length || !owner) return
    e.preventDefault()
    if (state() === 'saving') return
    setPhotos(previous => [...previous, ...images.map(file => ({ file, assetId: newId(), uploaded: 0 }))])
    void savePhotos()
  }

  return (
    <div class="capture" data-testid="capture">
      <Switch>
        <Match when={state() === 'checking'}>
          <p class="capture-hint">{COPY.loading}</p>
        </Match>
        <Match when={state() === 'anon'}>
          <p class="capture-hint">Sign in to {COPY.appName} first, then try again.</p>
          {!isTauri && <a class="primary-btn capture-open" href="/">Open {COPY.appName}</a>}
        </Match>
        <Match when={true}>
          <textarea
            ref={input}
            class="capture-input"
            data-testid="capture-input"
            placeholder={`Drop it in your ${COPY.unsorted}: a thought, a link, or paste an image`}
            value={text()}
            disabled={state() === 'saving'}
            onInput={(e) => { setText(e.currentTarget.value); if (state() === 'saved') setState('ready') }}
            onPaste={(e) => void onPaste(e)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                saveText()
              }
            }}
          />
          <div class="capture-foot">
            <div aria-live="polite" class="capture-status" data-testid="capture-status" data-state={state()}>
              {state() === 'saved' ? <><BoardIconSvg icon="paw" size={16} /> Saved to your {COPY.unsorted}</> : state() === 'error' ? message() : isTauri ? 'Enter to save · Esc to close' : 'Enter to save'}
            </div>
            {!isTauri && state() === 'saved' && <a class="bar-btn" data-testid="capture-open" href="/">Open {COPY.appName}</a>}
            {photos().length > 0 && state() !== 'saving' && <button class="bar-btn" onClick={() => void savePhotos()}>Retry images</button>}
            <button class="primary-btn" data-testid="capture-save" disabled={!text().trim() || state() === 'saving'} onClick={saveText}>Save</button>
          </div>
        </Match>
      </Switch>
    </div>
  )
}
