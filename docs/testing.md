# Testing

## Commands

```bash
pnpm test:changed     # while working: all unit tests, and the browser tests your changes need, usually under 2 minutes
pnpm test             # all unit and server tests, about 6 seconds
pnpm test:e2e         # everything, in all five browser setups
pnpm --filter web exec playwright test todos --project=chromium   # one spec
```

- `test:changed` compares with `origin/main`; pass another base if you need one. It runs desktop specs in Chromium and phone and tablet specs in WebKit. Desktop WebKit, which the Mac app uses, is left to CI, which runs everything. The subjects it matches are in `apps/web/e2e/changed.ts`.
- Set `E2E_WORKERS=<n>` (default 4) for more or fewer tests at once. Don't pass `--workers`: each worker needs a server of its own.
- Set `E2E_PORT_OFFSET=<n>` when another checkout is running its tests.

## Which kind of test

| The question | Test |
| --- | --- |
| Does this calculation, parser or merge give the right answer? | Unit test beside the code, in `packages/core` or `apps/web/src` |
| Does the server allow, refuse, store or hide this? | Server integration test in `apps/server/src` (a real database, no browser) |
| Can a person do this, and is it still there after a reload? | Playwright spec in `apps/web/e2e` |
| Does it work with fingers and an on-screen keyboard? | `mobile-*.spec.ts` or `tablet-*.spec.ts`, with `e2e/touch.ts` |
| Is a big board fast? | `render-rules.spec.ts` for the rules (can fail a PR), `perf*.spec.ts` for the speed (reported only) |

Test a rule once, at the cheapest level that can catch it breaking. Use the browser for the path a person takes through it, not for every combination.

## How the browser tests run

- Every Playwright worker has a Worker, database and file storage of its own, made fresh for each run (`e2e/serve.mjs`). That Worker serves the built site with its real security headers. Nothing reaches the internet.
- Tests in one worker run one after another as the same user, so each test uses its own `freshBoard()`.
- CI has ten browser jobs: WebKit in 4, Chromium in 3, phones and tablets in 3. Databases are kept in memory there.
- Desktop WebKit draws at one pixel per pixel, because drawing four times as many made it slower. Specs for code that reads the screen's density ask for 2.
- Layout is checked in the dark theme only. `themeRules.test.ts` fails if a theme rule could move anything, and `theme.test.ts` checks contrast in both themes.

**To avoid tests that sometimes fail:**
1. Wait for what a person would see, never for a number of milliseconds.
2. Before measuring something that moves, use `settled()`. To check the movement itself, control the clock (`page.clock`).
3. Before reading the server, use `waitForSync()`.
4. If a test needs a retry, find out why. Several of ours turned out to be bugs in the app.

## When CI warns

- **Passed only on a retry:** the test or the app has a race. Reproduce it with `--repeat-each=20`.
- **Tests are slower:** a job's tests went over the budget in `ci.yml`. Open the job's summary for its slowest tests. Fix the slow one, or raise the budget in the PR that needs it and say why. GitHub's machines differ by about 30%, so check that the warning repeats.

## Before and after

Measured on GitHub Actions in December 2026. "After" is five full runs of one commit: `main` with the bug fixes in #120, #127, #128, #129 and #132.

| | Before | After |
| --- | --- | --- |
| Wait for a PR's checks (median) | 13.3 min | 5.4 min (5.2 to 5.7) |
| Browser-test machine time per run | 76 to 78 min | 36.7 to 38.6 min |
| Retries | 1 to 3 in most runs, and 1 run in 4 failed | none in 5 runs |

Up to 22 seconds of each wait was queueing. It is much longer when several PRs run at once, because GitHub runs about 20 of our jobs at a time.

## What is covered

Specs are in `apps/web/e2e`, server tests in `apps/server/src`. Phone and tablet versions have the same name with `mobile-` or `tablet-` in front.

**Must never lose coverage**

| Behaviour | Where |
| --- | --- |
| Edits survive being offline, reloads and failed saves | `sync`, `local-durability`, `open-unsynced-board`, `sync-poll` |
| Two people editing at once | `multiplayer*`, `sync` ("edits to different fields merge"), `synced-notes`, `areas-sync`, `tables-multiplayer` |
| Private Inboxes | `toybox`, `board-inbox`, `mobile-inbox`, `synced-notes`, `server.test.ts` |
| Board access, share links, removed people | `access`, `access-live`, `share`, `access.test.ts`, `server.test.ts` |
| Deleted comments stay private | `comments`, `server.test.ts` ("a deleted comment is private to its author until restored") |
| Uploaded files never run on our site | `files` ("an uploaded HTML file never runs as a page") |
| Agent proposals need a person's approval | `agents`, `tables-agents`, `agents.integration.test.ts` |
| Signing in and out, accounts | `accounts`, `auth-throttle`, `sync`, `local-durability`, `auth.integration.test.ts` |
| Touch gestures and the iPhone keyboard, in WebKit | `mobile-gestures`, `mobile-editing`, `mobile-sheet-keyboard`, `tablet-gestures` |
| Creating, editing, moving, undo, paste and zoom, in both engines | `canvas`, `cards`, `clipboard`, `bury-undo`, `grid`, `mobile-clipboard` |
| The rules that keep big boards fast | `render-rules`, `canvas` ("zooming far out switches cards to low detail") |

**Features**

| Feature | Where |
| --- | --- |
| Notes, markdown and synced copies | `markdown`, `synced-notes`, `copies`, `context-clipboard` |
| To-dos, columns, labels, colours | `todos`, `hide-done-board`, `collapsible-columns`, `labels`, `colour-cards`, `icons` |
| Tables | `tables*` |
| Images, files, links, movies, conventions | `image-*`, `files`, `link-previews`, `movies`, `convention-board` |
| Sketches and stickers | `sketches`, `sticker*` |
| Areas, connections, alignment, moving to boards | `areas*`, `connection-arrowheads`, `alignment-lock`, `move-*` |
| Finding boards | `board-navigation`, `board-search`, `board-favourites`, `navigation` |
| Conversations and agents | `agent-canvas*`, `agents`, `distill` |
| Profiles, comments, push | `profiles`, `avatar*`, `comments`, `push`, `mobile-pwa` |
| Selection controls, menus, keyboard use | `selection-*`, `keyboard-cards`, `toolbar-regressions`, `polish` |
| Motion and layout | `motion`, `fluid-interface`, `mobile-sheet-motion`, `visual-*`, `theme` |
| The phone layout | `mobile-shell`, `mobile-viewer`, `mobile-favourites`, `mobile-bury-sink` |
| Errors, bad data, old versions, updates | `errors`, `malformed`, `compat`, `updates` |
| Export and guides | `export`, `sticker-export`, `guides` |
| Desktop app | `desktop` |
| Chrome clipper | `apps/extension` (its own CI job) |
