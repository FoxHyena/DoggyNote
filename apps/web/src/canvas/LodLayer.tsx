import { cacheStickerAlpha } from '../ui/StickerImage.tsx'
import { createEffect, createSignal, onCleanup, onMount } from 'solid-js'
import { boardConvention, intersects, isBoardInkSize, sketchOf, swatchHex, stickerBounds, stickerHeight, worldToScreen, type Card, type Rect } from '@doggynote/core'
import { CARD_COLORS, cardColor, customText, isPresetColor, type CardColor } from '@doggynote/theme'
import { drawInkStroke } from '../drawing/InkLayer.tsx'
import { theme as themeSignal } from '../theme.ts'
import * as doc from '../state/doc.ts'
import { boardId, camera, selection, viewport } from '../state/ui.ts'
import { columnChildren } from '../state/actions.ts'
import { columnCollapsed, hiddenByColumn } from '../state/columns.ts'
import { foldsWatched } from '../state/todos.ts'
import { assetUrl } from '../state/api.ts'
import { acquireUrl, releaseUrl } from '../state/assets.ts'
import { acquireStickerOutline } from '../state/stickerOutline.ts'
import { user } from '../state/session.ts'
import { COLUMN_HEADER, COLUMN_INSET, cardHeight, rectOf, worldSticker } from './layout.ts'
import { drawTable, trackTable } from './lodTable.ts'

// Zoomed out, a board can put a thousand cards on screen. As DOM that costs
// ~60 ms a frame (the browser re-layerizes every card); drawn into one canvas
// it's ~1 ms. Cards become simple shapes: colour, a few text bars, image
// thumbnails, a tile for boards. Hit-testing is geometric (see Canvas.tsx).

type Palette = Record<string, string>

function readPalette(): Palette {
  const cs = getComputedStyle(document.documentElement)
  const get = (n: string) => cs.getPropertyValue(n).trim()
  const p: Palette = {
    card: get('--dn-card'),
    panel: get('--dn-panel'),
    border: get('--dn-border'),
    muted: get('--dn-text-muted'),
    selection: get('--dn-selection'),
  }
  for (const c of CARD_COLORS) {
    p[`${c}-bg`] = get(`--dn-card-${c}-bg`)
    p[`${c}-text`] = get(`--dn-card-${c}-text`)
    // Tables use their own, quieter fills in the dark theme (cells, rows and tags).
    p[`table-${c}-bg`] = get(`--dn-table-${c}-bg`)
    p[`table-${c}-text`] = get(`--dn-table-${c}-text`)
  }
  p.emptyInk = get('--dn-table-empty-ink')
  p.customInkDark = get('--dn-custom-ink-dark')
  p.customInkLight = get('--dn-custom-ink-light')
  return p
}

/** A card's tint as canvas colours, or null for none. Synced data: anything unknown is none. */
function tintOf(pal: Palette, color: unknown, fallback: CardColor = 'none'): { bg: string; text: string } | null {
  const c = cardColor(color, fallback)
  if (c === 'none') return null
  return isPresetColor(c) ? { bg: pal[`${c}-bg`], text: pal[`${c}-text`] } : { bg: c, text: pal[customText(c)] }
}

/** Image cards draw a frame this wide (world px) in their tint, as `.card-image.colored` does. */
const IMAGE_FRAME = 3

// Overview thumbnails live in ONE atlas canvas (112×84 cells). Each image is
// loaded, copied into its cell, and released at once. 300 images
// cost ~11 MB instead of ~60 MB of decodes plus a GPU surface per canvas.
// The atlas is dropped when the overview unmounts (zooming back in).
const CELL_W = 112
const CELL_H = 84
const COLS = 16
type Slot = { sx: number; sy: number; sw: number; sh: number }
const slots = new Map<string, Slot | 'loading'>()
const outlineLoads = new Map<string, () => void>()
let atlasGeneration = 0
let atlas: HTMLCanvasElement | null = null
let nextCell = 0
const [thumbTick, setThumbTick] = createSignal(0)
export const [thumbsLoaded, setThumbsLoaded] = createSignal(0)

function atlasFor(cell: number): HTMLCanvasElement {
  const rowsNeeded = Math.floor(cell / COLS) + 1
  if (!atlas) {
    atlas = document.createElement('canvas')
    atlas.width = COLS * CELL_W
    atlas.height = Math.max(4, rowsNeeded) * CELL_H
  } else if (rowsNeeded * CELL_H > atlas.height) {
    const grown = document.createElement('canvas')
    grown.width = atlas.width
    grown.height = Math.max(rowsNeeded * CELL_H, atlas.height * 2)
    grown.getContext('2d')!.drawImage(atlas, 0, 0)
    atlas.width = atlas.height = 0
    atlas = grown
  }
  return atlas
}

function loadThumb(assetId: string, key: string, sticker: boolean, outlined: boolean) {
  const generation = atlasGeneration
  const render = outlined ? acquireStickerOutline(assetId, user()?.id ?? null) : undefined
  if (render) outlineLoads.set(key, render.release)
  void (render?.url ?? acquireUrl(assetId, 'thumb').catch(() => assetUrl(assetId, 'thumb')))
    .then((src) => {
      const release = () => {
        if (outlineLoads.get(key) === render?.release) outlineLoads.delete(key)
        if (render) render.release()
        else if (src.startsWith('blob:')) releaseUrl(src)
      }
      if (generation !== atlasGeneration) { release(); return }
      // <img> rather than fetch(): it's the path that works everywhere, including
      // the desktop webview loading cross-origin from the server.
      const img = new Image()
      img.decoding = 'async'
      // CORS-clean, so the atlas isn't tainted (the server allows the desktop origin).
      img.crossOrigin = 'anonymous'
      img.onload = () => {
        if (generation === atlasGeneration && slots.get(key) === 'loading') {
          if (sticker) cacheStickerAlpha(assetId, img)
          const scale = Math.min(CELL_W / img.naturalWidth, CELL_H / img.naturalHeight)
          const sw = Math.max(1, Math.round(img.naturalWidth * scale))
          const sh = Math.max(1, Math.round(img.naturalHeight * scale))
          const cell = nextCell++
          const a = atlasFor(cell)
          const sx = (cell % COLS) * CELL_W
          const sy = Math.floor(cell / COLS) * CELL_H
          a.getContext('2d')!.drawImage(img, sx, sy, sw, sh)
          slots.set(key, { sx, sy, sw, sh })
          setThumbsLoaded((n) => n + 1)
          setThumbTick((n) => n + 1)
        }
        // Copied into the atlas; let the decoded image go. Detach both handlers
        // first: clearing src fires "error", which would evict the thumbnail and
        // reload it forever.
        img.onload = img.onerror = null
        img.src = ''
        release()
      }
      img.onerror = () => {
        if (generation === atlasGeneration) slots.delete(key)
        release()
      }
      img.src = src
    }).catch(() => {
      if (generation === atlasGeneration) slots.delete(key)
      if (outlineLoads.get(key) === render?.release) outlineLoads.delete(key)
      render?.release()
    })
}

function thumb(assetId: string, sticker = false, outlined = false): Slot | null {
  // An image card can use the same source asset without the sticker decoration.
  const key = outlined ? `outline:${assetId}` : assetId
  const t = slots.get(key)
  if (t && t !== 'loading') return t
  if (!t) {
    slots.set(key, 'loading')
    loadThumb(assetId, key, sticker, outlined)
  }
  return null
}

function clearThumbs() {
  atlasGeneration++
  for (const release of outlineLoads.values()) release()
  outlineLoads.clear()
  slots.clear()
  nextCell = 0
  if (atlas) atlas.width = atlas.height = 0
  atlas = null
  setThumbsLoaded(0)
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2))
}

export function LodLayer() {
  let el!: HTMLCanvasElement
  const [palette, setPalette] = createSignal<Palette>({})
  onMount(() => setPalette(readPalette()))
  // Theme changes swap the CSS variables; re-read them.
  createEffect(() => {
    themeSignal()
    queueMicrotask(() => setPalette(readPalette()))
  })

  let frame = 0
  const draw = () => {
    frame = 0
    const v = viewport()
    const cam = camera()
    const pal = palette()
    // 1× is plenty for shapes this small, and a Retina backing store would be 4× the memory.
    const dpr = 1
    if (el.width !== Math.round(v.width * dpr) || el.height !== Math.round(v.height * dpr)) {
      el.width = Math.round(v.width * dpr)
      el.height = Math.round(v.height * dpr)
    }
    const ctx = el.getContext('2d')!
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, v.width, v.height)
    const view: Rect = { x: cam.x, y: cam.y, w: v.width / cam.zoom, h: v.height / cam.zoom }
    const z = cam.zoom
    const sel = selection()
    const cards = doc
      .cardsOn(boardId())
      .filter(c => !c.columnId && !hiddenByColumn(c.id))
      .sort((a, b) => (a.type === 'area' ? -1 : b.type === 'area' ? 1 : (a.z ?? 0) - (b.z ?? 0)))

    const drawCard = (c: Card, x: number, y: number, w: number, h: number) => {
      const tint = tintOf(pal, c.color)
      const bg = tint?.bg ?? pal.card
      if (c.type === 'area') {
        ctx.fillStyle = pal.panel; roundRect(ctx, x, y, w, h, 12 * z); ctx.fill(); ctx.strokeStyle = pal.border; ctx.lineWidth = 1; ctx.stroke(); ctx.fillStyle = pal.muted; ctx.fillRect(x + 24 * z, y + 20 * z, Math.min(160, c.w / 3) * z, Math.max(1, 6 * z)); return
      }
      if (c.type === 'table') { drawTable(ctx, pal, c, x, y, w, h, z, tint, doc.canWriteObject(c)); return }
      if (c.type === 'board') {
        // Synced data: tolerate a card whose content is missing.
        const b = doc.getBoard((c as Card<'board'>).content?.boardId)
        if (boardConvention(c.content)) {
          // A convention board is a card: its tile at the top left, the title and details as bars.
          const t = Math.min(44 * z, w * 0.3)
          ctx.fillStyle = pal.card; roundRect(ctx, x, y, w, h, 6 * z); ctx.fill()
          ctx.fillStyle = tintOf(pal, b?.color, 'gold')?.bg ?? pal['none-bg']
          roundRect(ctx, x + 12 * z, y + 10 * z, t, t, t * 0.25); ctx.fill()
          ctx.fillStyle = pal.muted
          ctx.fillRect(x + 22 * z + t, y + 10 * z + t * 0.3, (w - 34 * z - t) * 0.8, Math.max(1, 6 * z))
          for (let i = 0, top = y + 22 * z + t; i < 3 && top + 6 * z < y + h - 8 * z; i++, top += 16 * z) ctx.fillRect(x + 12 * z, top, (w - 24 * z) * (0.7 - i * 0.15), Math.max(1, 5 * z))
          return
        }
        const s = Math.min(w, h) * 0.55
        ctx.fillStyle = tintOf(pal, b?.color, 'gold')?.bg ?? pal['none-bg']
        roundRect(ctx, x + (w - s) / 2, y + h * 0.1, s, s, s * 0.22)
        ctx.fill()
        ctx.fillStyle = pal.muted
        ctx.fillRect(x + w * 0.2, y + h * 0.1 + s + h * 0.08, w * 0.6, Math.max(1, h * 0.06))
        return
      }
      if (c.type === 'image') {
        const assetId = (c as Card<'image'>).content?.assetId
        const t = typeof assetId === 'string' ? thumb(assetId) : null
        // A caption sits under the picture: keep the picture's shape and draw the caption as a bar.
        const { width: iw, height: ih } = (c as Card<'image'>).content ?? {}
        const ph = iw > 0 && ih > 0 ? Math.min(h, (w * ih) / iw) : h
        if (t && atlas) ctx.drawImage(atlas, t.sx, t.sy, t.sw, t.sh, x, y, w, ph)
        else {
          ctx.fillStyle = pal.border
          ctx.fillRect(x, y, w, ph)
        }
        if (tint) {
          // The frame, inside the picture's edge (no size change), as on the card.
          // At least a couple of screen pixels, so the tint still reads zoomed far out.
          const f = Math.min(Math.max(2, IMAGE_FRAME * z), w / 2, ph / 2)
          ctx.fillStyle = tint.bg
          ctx.fillRect(x, y, w, f)
          ctx.fillRect(x, y + ph - f, w, f)
          ctx.fillRect(x, y, f, ph)
          ctx.fillRect(x + w - f, y, f, ph)
        }
        if (h - ph >= 1) {
          ctx.fillStyle = bg
          ctx.fillRect(x, y + ph, w, h - ph)
          ctx.fillStyle = tint?.text ?? pal.muted
          if (tint) ctx.globalAlpha = 0.35
          ctx.fillRect(x + w * 0.08, y + ph + (h - ph) * 0.4, w * 0.6, Math.max(1, Math.min(h - ph, 8 * z) * 0.4))
          ctx.globalAlpha = 1
        }
        return
      }
      if (c.type === 'sketch' || c.type === 'ink') {
        // The paper (sketches), then the ink itself, scaled from the card's logical space.
        const sketch = c.type === 'sketch' ? sketchOf(c) : null
        const logical = sketch ?? (isBoardInkSize(c.content) ? c.content : null)
        if (!logical) return
        const ph = sketch ? Math.min(h, (w * sketch.height) / sketch.width) : h
        if (sketch) {
          ctx.fillStyle = sketch.background
          roundRect(ctx, x, y, w, ph, 3 * z * 2)
          ctx.fill()
          if (h - ph >= 1) {
            ctx.fillStyle = bg
            ctx.fillRect(x, y + ph, w, h - ph)
            ctx.fillStyle = pal.muted
            ctx.fillRect(x + 12 * z, y + ph + (h - ph) * 0.4, w * 0.45, Math.max(1, 7 * z))
          }
        }
        const strokes = doc.strokesOn(c.id)
        if (!strokes.length) return
        const k = Math.min(w / logical.width, ph / logical.height)
        ctx.save()
        ctx.beginPath()
        ctx.rect(x, y, w, ph)
        ctx.clip()
        ctx.translate(x + (w - logical.width * k) / 2, y + (ph - logical.height * k) / 2)
        ctx.scale(k, k)
        for (const s of strokes) drawInkStroke(ctx, s)
        ctx.restore()
        return
      }
      if (c.type === 'swatch') {
        // The colour on top, the name/HEX strip under it, as on the card.
        ctx.fillStyle = bg
        roundRect(ctx, x, y, w, h, 3 * z * 4)
        ctx.fill()
        const ph = Math.min(h, 120 * z)
        ctx.fillStyle = swatchHex(c as Card<'swatch'>)
        ctx.fillRect(x, y, w, ph)
        if (h - ph >= 1) {
          ctx.fillStyle = pal.muted
          ctx.fillRect(x + 12 * z, y + ph + (h - ph) * 0.4, w * 0.45, Math.max(1, 7 * z))
        }
        return
      }
      const film = c.type === 'movie' ? (c as Card<'movie'>).content : null
      // A movie card with a title picked (an unpicked one draws like a text card).
      if (film && (film.tmdbId || film.imdbId)) {
        // Like the card: a tall poster with a caption under it, or a row (poster left) in a column.
        ctx.fillStyle = bg
        roundRect(ctx, x, y, w, h, 3 * z * 4)
        ctx.fill()
        const pad = 10 * z
        const tall = !c.columnId
        const pw = tall ? Math.max(1, w - pad * 2) : Math.max(1, Math.min(72 * z, w / 3))
        // Leave room for the caption under a tall poster.
        const ph = Math.max(1, Math.min(pw * 1.5, h - pad * 2 - (tall ? 26 * z : 0)))
        const assetId = film.assetId
        const t = typeof assetId === 'string' ? thumb(assetId) : null
        if (t && atlas) ctx.drawImage(atlas, t.sx, t.sy, t.sw, t.sh, x + pad, y + pad, pw, ph)
        else {
          ctx.fillStyle = pal.border
          ctx.fillRect(x + pad, y + pad, pw, ph)
        }
        // Watched posters step back into greys, as on the card. Blend modes, not
        // ctx.filter: WebKit (the Mac app, iOS) ignores canvas filters.
        if (film.watched) {
          // Any colourless fill takes the saturation out; a pixel wider, for the poster's soft edge.
          ctx.globalCompositeOperation = 'saturation'
          ctx.fillStyle = 'black'
          ctx.fillRect(x + pad - 1, y + pad - 1, pw + 2, ph + 2)
          ctx.globalCompositeOperation = 'source-over'
          // Light: faded into the card. Dark: lifted, so a dark poster doesn't melt into it.
          const dark = document.documentElement.dataset.theme !== 'light'
          ctx.globalAlpha = dark ? 0.15 : 0.2
          ctx.fillStyle = dark ? pal['none-text'] : bg
          ctx.fillRect(x + pad, y + pad, pw, ph)
          ctx.globalAlpha = 1
        }
        ctx.fillStyle = pal.muted
        ctx.globalAlpha = 0.35
        const tx = tall ? x + pad : x + pad * 2 + pw
        const ty = tall ? y + pad + ph + 8 * z : y + pad
        const tw = Math.max(1, tall ? pw * 0.8 : w - (tx - x) - pad)
        ctx.fillRect(tx, ty, tw, Math.max(1, 8 * z))
        ctx.fillRect(tx, ty + 14 * z, tw * 0.6, Math.max(1, 7 * z))
        ctx.globalAlpha = 1
        return
      }
      ctx.fillStyle = c.type === 'column' ? pal.panel : bg
      roundRect(ctx, x, y, w, h, 3 * z * 4)
      ctx.fill()
      if (c.type === 'column') {
        ctx.strokeStyle = pal.border
        ctx.lineWidth = 1
        ctx.stroke()
        // Header strip, then children stacked like the real column.
        if (tint) {
          ctx.fillStyle = bg
          ctx.fillRect(x, y, w, Math.min(h, 50 * z))
        }
        if (columnCollapsed(c)) {
          ctx.fillStyle = pal.muted
          ctx.font = `${Math.max(1, 12 * z)}px sans-serif`
          ctx.fillText(typeof (c as Card<'column'>).content?.title === 'string' ? (c as Card<'column'>).content.title || 'Column' : 'Column', x + 14 * z, y + 20 * z, w - 28 * z)
          const count = columnChildren(c.id).length
          ctx.fillText(`${count} ${count === 1 ? 'card' : 'cards'}`, x + 14 * z, y + 40 * z, w - 28 * z)
          return
        }
        let cy = y + (COLUMN_HEADER + COLUMN_INSET - 1) * z
        for (const k of columnChildren(c.id)) {
          if (foldsWatched(k)) continue
          const kh = cardHeight(k) * z
          drawCard(k, x + (COLUMN_INSET + 1) * z, cy, w - (COLUMN_INSET + 1) * 2 * z, kh)
          cy += kh + COLUMN_INSET * z
        }
        return
      }
      // Text-ish cards: a few bars where the lines would be.
      ctx.fillStyle = tint?.text ?? pal.muted
      ctx.globalAlpha = 0.35
      const pad = 14 * z
      const lineH = 16 * z
      const lines = Math.max(1, Math.min(6, Math.floor((h - pad * 2) / lineH)))
      for (let i = 0; i < lines; i++) {
        const lw = (w - pad * 2) * (i === lines - 1 && lines > 1 ? 0.6 : 1)
        ctx.fillRect(x + pad, y + pad + i * lineH, lw, Math.max(1, lineH * 0.5))
      }
      ctx.globalAlpha = 1
    }

    for (const c of cards) {
      const r = rectOf(c.id)
      if (!r || !intersects(view, r)) continue
      const h = r.h
      const p = worldToScreen(cam, r)
      drawCard(c, p.x, p.y, r.w * z, h * z)
      if (sel.has(c.id)) {
        ctx.strokeStyle = pal.selection
        ctx.lineWidth = 2
        ctx.strokeRect(p.x - 3, p.y - 3, r.w * z + 6, h * z + 6)
      }
    }
    // Stickers remain independent overlays above every ordinary card at overview.
    for (const s of [...doc.stickersOn(boardId())].filter(s => !hiddenByColumn(s.id)).map(worldSticker).sort((a, b) => a.z - b.z || a.id.localeCompare(b.id))) {
      if (!intersects(view, stickerBounds(s))) continue
      const t = thumb(s.content.assetId, true, s.content.format === 'static')
      if (!t || !atlas) continue
      const h = stickerHeight(s), p = worldToScreen(cam, { x: s.x + s.w / 2, y: s.y + h / 2 })
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(s.angle * Math.PI / 180)
      ctx.drawImage(atlas, t.sx, t.sy, t.sw, t.sh, -s.w * z / 2, -h * z / 2, s.w * z, h * z)
      ctx.restore()
    }
  }

  createEffect(() => {
    // Track everything draw() reads, then draw once per frame at most.
    camera()
    viewport()
    palette()
    selection()
    thumbTick()
    for (const s of doc.stickersOn(boardId())) void (s.x, s.y, s.w, s.angle, s.z, s.areaId, s.content.assetId)
    for (const c of doc.cardsOn(boardId())) void (c.x, c.y, c.w, c.h, c.z, c.color, c.columnId, c.areaId, c.order, columnCollapsed(c), c.type === 'swatch' && (c as Card<'swatch'>).content?.hex, c.type === 'sketch' && (c.content, c.sketchTitle, c.sketchPaper), (c.type === 'sketch' || c.type === 'ink') && doc.strokesOn(c.id), c.type === 'table' && trackTable(c))
    if (!frame) frame = requestAnimationFrame(draw)
  })
  onCleanup(() => {
    cancelAnimationFrame(frame)
    clearThumbs()
    // Release the canvas backing store right away.
    el.width = el.height = 0
  })

  return <canvas ref={el} class="lod-layer" data-testid="lod-layer" data-thumbs={thumbsLoaded()} aria-label="Board overview" />
}
