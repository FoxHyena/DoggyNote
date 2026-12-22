<p align="center">
  <img src="apps/desktop/src-tauri/icons/128x128.png" width="96" height="96" alt="DoggyNote icon">
</p>

<h1 align="center">DoggyNote</h1>

<p align="center">
  A fast, cosy, dog-themed board app for collecting ideas. A self-hosted Milanote for a few friends.<br>
  <a href="https://notepad.dog"><b>notepad.dog</b></a> · <a href="https://notepad.dog/api/desktop/download">Download for Mac</a>
</p>

<p align="center">
  <img src="docs/screenshots/board-dark.png" alt="A DoggyNote board with notes, a packing-list column, to-dos, images, a link preview, a PDF and connectors" width="900">
</p>

DoggyNote is an infinite canvas for notes, to-do lists, tables, images, links and files. You arrange them freely, group them into columns, nest boards inside boards, and draw lines between them. It's built for a handful of people sharing one server. It runs as a native Mac app, and anyone can view a board you share in their browser.

It's designed to stay fast on big boards. The Mac app is a small native app (about 13 MB), not a bundled copy of Chrome. A board with a thousand cards and hundreds of images pans at a steady 60 fps.

## Features

**On the board**
- **Notes in Markdown** with live preview: headings, bold, lists, checklists and links render as you type.
- **Tables** with typed columns (text, number, checkbox, date, tag and paw rating), bold, alignment and fills, one-off sort, paste from a spreadsheet, and a compact bar or phone dock for editing. Agents can read and propose them.
- **To-do lists** with optional schedule dates, deadlines and flags per task, **columns** that cards snap into, and **boards inside boards** with icons and colours.
- **Images**: paste, drop or upload. Several sizes are stored, so zoomed-out boards stay light.
- **Chrome image clipper** (private test): hover an image on the web, choose a board, and save it to that board’s Inbox. Place it on the canvas later. [Install and build instructions](apps/extension/README.md).
- **Links** unfurl into previews with title, description and image.
- **Files** up to 50 MB (PDFs, docs, zips…). PDFs show their first page.
- **Connectors** snap to a card edge or an individual checklist task.
- **Dot grid and snap to grid** (⌘'): cards land on the grid when you move or resize them, with a trackpad tick in the Mac app.
- **Colours**, multi-select, undo/redo, and **Buried bones** (trash) to dig things back up.
- **Fetch** (⌘K) searches every board.
- **Select before opening**: click a board to select it, Enter to rename, and double-click or choose Open to go inside. View-only links open boards with one click.

**Working together**
- **Live collaboration:** type together in Markdown notes, see people, cursors and selections, preview drags and resizes, follow a friend's view, and point somewhere with **Look here**. Note typing merges through Yjs; other card fields retain their existing merge rules.
- **Works offline.** Edits wait on your device and sync when you're back.
- **Comment threads** on any card: replies, resolve/reopen, and edit or delete your own messages.
- **View-only share links**: anyone can look, nobody can edit. Turn a link off at any time.
- **Private personal boards**, with inherited access for nested boards. Share view or edit access by username, or send a seven-day editing invitation that requires sign-in. Choose **Stop new joins** to close an invitation. People who joined keep their access until you remove them under **People with access**.
- **Profile names** separate your visible name from your sign-in username. Set one in Account → Edit profile or during signup; names support spaces and emoji, and clearing one falls back to your username.
- **Collaboration colour** in Account → Edit profile sets the avatar ring, cursor and Look here ping.
- **Account invitations** from the admin People dashboard: single-use signup links, password recovery and session revocation. New accounts start with their own personal home.
- **Quiet save status**: changes save locally and sync quickly without flashing on every edit. Open Save status for pending work, retry and recovery copies if board access changes.
- **Agent connections**: a scoped, revocable [local MCP connector](docs/mcp-setup.md) lets agents read boards and propose changes. Preview, approve, reject or reverse their edits inside the app.

**Just for you**
- **Private Inbox**: a place only you can see. Jot something down now and drag it onto a board later. Privacy is enforced by the server, not just hidden in the app.
- **Quick capture** (⌃⌥Space in the Mac app): a little window from anywhere that drops a thought, link or image into your Inbox.

**Getting things out**
- **Export as PNG**: the whole board or a selection, at 1× or 2×, on the canvas colour or a transparent background.

**Look and feel**
- **Light and dark themes** (or follow the system). Every colour pair is tested for readable contrast.
- **Mildly dog-themed**: a paw cursor, a wagging-tail loader, a Doghouse home board and Buried bones.
- **The Mac app updates itself.** Browsers get a "new version" toast.

## Screenshots

| | |
|---|---|
| <img src="docs/screenshots/board-light.png" alt="The same board in the light theme"> | <img src="docs/screenshots/comments.png" alt="A comment thread open beside a card"> |
| **Light theme** | **Comment threads** on any card |
| <img src="docs/screenshots/toybox.png" alt="The Inbox panel listing private notes and a link"> | <img src="docs/screenshots/export.png" alt="The Export as PNG menu"> |
| **Inbox**, your private capture space | **Export** a board or selection as PNG |

## Getting it

- **Mac app:** [download the latest version](https://notepad.dog/api/desktop/download), open the disk image and drag DoggyNote to Applications. The app updates itself after installation. Older releases used a self-signed certificate and may need right-click → **Open** on first launch.
- **Browser:** sign in at [notepad.dog](https://notepad.dog).
- **Accounts:** ask an admin for a signup invitation. Admins create and revoke invitations under **Account → Manage people**; public signup is disabled.

Personal boards are private by default; nested boards inherit access from their parents. Server admins can administer ordinary boards, while each person's Inbox remains private even from other admins. Existing installations keep their shared home and current members when migrated; new accounts are not added to that legacy space automatically. Editing links can optionally offer signup when their owner enables it.

## How it's built

| Part | What |
|---|---|
| `apps/web` | The canvas app and the read-only share viewer. SolidJS + Vite, plain DOM cards, a canvas overview when zoomed far out |
| `apps/desktop` | The Mac app: a Tauri 2 shell around the web app (Keychain sign-in, global shortcut, native save dialog, auto-update) |
| `apps/server` | A Cloudflare Worker (Hono) with D1 (SQLite) for boards and R2 for images and files. Runs on the free tier |
| `apps/mcp` | Local stdio MCP adapter using scoped DoggyNote credentials; changes require in-app approval |
| `packages/core` | Pure TypeScript shared by app and server: geometry, connectors, undo, Markdown parsing |
| `packages/theme` | Colour tokens for both themes, contrast tests, and the dog-themed wording |

### Development

```bash
pnpm install
pnpm --filter server e2e:serve    # local Worker with test users rex / goodboy123 and fido / fetchfetch
pnpm dev                          # web app on http://localhost:5173
pnpm --filter desktop dev         # the Mac app against the dev server

pnpm test                         # unit tests
pnpm test:changed                 # only the tests your changes need (docs/testing.md)
pnpm test:e2e                     # Playwright end-to-end tests, WebKit + Chromium
```

Every pull request runs typecheck, unit tests, the full end-to-end suite on WebKit and Chromium, and a performance check. After merging to `main`, manually run the Release workflow to stage signed Mac artifacts and deploy the server and web app. Each Worker advertises the staged updater matching its own version, so a new desktop is exposed together with its compatible server. The fallback updater and GitHub release publish after deployment. [`CLAUDE.md`](CLAUDE.md) holds the project's rules: colours, performance, privacy and API compatibility.

Display names require `0020_display_names.sql` before deploying the updated Worker. The API changes are additive, so older desktop clients remain supported.

For multiplayer, apply migrations through `0012_multiplayer.sql` and release the Worker, web app and compatible desktop updater together. Desktop versions below `0.3.0`, and clients without sync protocol 3, are prompted to update. Older queued note replacements become recovery drafts. [Multiplayer architecture, release ordering and rollback limits](docs/multiplayer.md) describe the coordinated release; deployment remains a separate action.

The Worker needs one secret, `ASSET_TOKEN_SECRET`, which signs image and file URLs for the desktop app. `deploy:all` generates it if it's missing. To set it by hand, run `openssl rand -base64 32 | pnpm --filter server exec wrangler secret put ASSET_TOKEN_SECRET`. The security review and its open items are in [`docs/security-review-2026-10.md`](docs/security-review-2026-10.md).

Notifications need a key of their own. Until it's set, the app doesn't offer them. Run this once, and keep the key: replacing it means everyone has to open DoggyNote again before notifications reach them.

```bash
cd apps/server && node scripts/vapid-key.mjs | pnpm exec wrangler secret put VAPID_KEY
```

They arrive through the browser's own push service (Apple, Google, Mozilla or Microsoft), which can't read them. On an iPhone or iPad, add DoggyNote to the Home Screen first. The Mac app doesn't have them yet.

Movie and show cards use [TMDB](https://www.themoviedb.org). Make a free account, open Settings → API, and copy the **API Read Access Token**. Then run `pnpm --filter server exec wrangler secret put TMDB_TOKEN` and paste it. Without the token the app still works, and movie search says it isn't set up yet. Posters are copied into R2 when a title is picked, so boards, share links and exports don't depend on TMDB afterwards.

The screenshots above come from a seeded demo board. To regenerate them, run `SHOTS=1 pnpm --filter web exec playwright test readme-shots --project=chromium`.

### Convention cards

Choose **Smart card → Conventions**, or paste a cons.fyi edition link onto a board. Pasting links works on a standard installation. Catalog search, edition snapshots and manual refresh use the public cons.fyi data feed. To enable them on an installation covered by the upstream data-use terms, set the Worker variable `CONS_FYI_CATALOG` to `enabled`. Saved details remain on the card when the provider is unavailable. [Data source and usage policy](https://github.com/consfyi/data#usage-policy)
