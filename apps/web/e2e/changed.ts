// Which specs a change needs: `pnpm test:changed` (scripts/test-changed.mjs) runs these. A quick check while
// working, not a replacement for CI, which always runs everything.

/** Files and specs that share a subject. The second pattern names the specs, where the words differ. */
export const TOPICS: [files: RegExp, specs?: RegExp][] = [
  [/sticker|telegram|webm/i, /sticker/],
  [/table/i],
  [/area|grouping/i, /areas/],
  [/movie|tmdb/i, /movies/],
  [/avatar/i],
  [/profile/i, /profile/],
  [/clipboard|paste/i, /clipboard/],
  [/sketch|ink|drawing|strokeEditor/i, /sketch/],
  [/label/i],
  [/todo/i],
  [/swatch|colour|ColorDots|color-dots/i, /colour-cards/],
  [/richtext|markdown|codemirror|mdlist|NoteCard/i, /markdown|editing/],
  [/synced|SyncedCopies|copies|labelcopy/i, /synced-notes|copies/],
  [/unfurl|LinkCard/i, /link-previews/],
  [/ImageCard|assets\.ts/i, /image-|cards\.spec/],
  [/FileCard|files\.ts/i, /files/],
  [/column/i, /columns/],
  [/chat|agent|proposal/i, /agent/],
  [/comment/i, /comments/],
  [/share|Viewer/, /share|viewer/],
  [/access|accounts?|auth|login|signup|session|crypto|admin/i, /access|accounts|auth-/],
  [/collaboration|multiplayer|realtime|presence/i, /multiplayer/],
  [/push|notif/i, /push/],
  [/convention/i, /convention/],
  [/extension/i],
  [/toybox|board-?inbox/i, /toybox|inbox/],
  [/favourite|boardPref/i, /favourite/],
  [/navigation|boardLists|sharedBoards/i, /navigation|board-search/],
  [/move/i, /move-/],
  [/export/i, /export/],
  [/motion|popover|floating|SheetGrip/i, /motion|fluid-interface/],
  [/SelectionBar|ContextMenu|MobileDock|EditDock/, /selection-/],
  [/connection/i, /connection-arrowheads/],
  [/bury|trash/i, /bury/],
  [/grid|dnd|layout|spatial/i, /grid|alignment-lock/],
  [/icon/i, /icons/],
  [/theme/i, /theme|render-rules/],
  [/docs\//, /guides/],
  [/update|version/i, /updates|compat/],
  [/sync|idb|recovery|lifecycle|requestPool/i, /sync|local-durability/],
  [/canvas\/|geometry|camera|viewport|LodLayer/, /canvas|gestures|render-rules/],
  [/\.css$|visual/, /visual-/],
]
/** What every change to the app gets: making, editing, moving and saving cards, with a mouse and by touch. */
export const CORE = /\/(cards|canvas|sync|mobile-editing)\.spec/

/** Changes that no browser test here looks at: writing, unit tests, and code with tests of its own. */
const ELSEWHERE = /\.(md|png|jpe?g|gif|webp)$|\.test\.|^(docs|\.github|\.claude|apps\/(extension|desktop))\//
const SPEC = /^apps\/web\/e2e\/.*\.spec\.ts$/

/** The specs to run, and the changed files with no subject of their own, which only get the core ones. */
export function specsFor(changed: string[], specs: string[]) {
  const wanted = new Set(changed.filter((f) => specs.includes(f))), unmatched: string[] = []
  for (const f of changed.filter((f) => !SPEC.test(f) && !ELSEWHERE.test(f))) {
    for (const s of specs) if (CORE.test(s)) wanted.add(s)
    const topics = TOPICS.filter(([files]) => files.test(f))
    if (!topics.length) unmatched.push(f)
    for (const [files, named = files] of topics) for (const s of specs) if (named.test(s.split('/').pop()!)) wanted.add(s)
  }
  return { specs: [...wanted].filter((s) => !/perf|readme-shots/.test(s)).sort(), unmatched }
}
