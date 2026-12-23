# Extensions: step 1 prototype

Question: can a board run someone else's web page inside a card, quickly and without giving it anything it shouldn't have?

Nothing here reaches users until the site sets `EXTENSIONS_URL` (see "Publishing" below). Without it the server refuses the `extension` card type and the app shows the usual unknown-card placeholder. The built-in test pages are served only where `DEV_DIAG=1` (never set in production), and drawn only with `VITE_PROTO_EXTENSIONS=1` or `localStorage['doggynote.proto.extensions'] = '1'`.

## How it works

- `ExtensionCard.tsx` loads the page in `<iframe sandbox="allow-scripts">`, so it has an origin of its own: no cookies, storage or access to the app.
- The page talks to its card over a `MessagePort`. It gets the theme and its own data. It can write (32 KB at most) only while the person is using the card, and for half a second after, so a field that saves on change isn't lost.
- Double-click or double-tap to use it; Escape or a press on the board to leave. One session of use is one undo step.
- Everyone with the board open sees changes live, and several people can use one card at once ("Using one together" below).
- While one is in use, the others on that person's screen don't run (see 5 below).
- A cap on live frames (`claimFrame`). Cards over the cap show their text summary. The one being used always runs, and takes an idle card's place if the cap is reached.

## What we learned

1. **An idle frame needs a cover over it.** `inert` and `pointer-events: none` stop the mouse, but WebKit still sent real touches into the frame, and the board never saw them. Simulated swipes in Playwright hid this; real taps showed it.
2. **The sandbox and CSP alone don't stop the page reaching the internet.** WebRTC isn't covered by `default-src 'none'`. Removing it from the page isn't enough, because a script in a `srcdoc` child frame gets a fresh copy: packets left the browser in both engines.
   Trusted Types closed that route in the versions tested. At first the rule was `trusted-types 'none'`, which also forbade `innerHTML` and so most frameworks. Now the page has one policy of ours (`GUARD` in `extensionPage.ts`) that lets ordinary markup through and refuses any that could make such a frame. Attacking both rules in Chromium and WebKit showed three things to keep:
   - **`XSLTProcessor` is removed.** It makes elements without asking Trusted Types, so it got past the stricter rule too.
   - **`window.trustedTypes` is removed.** Through `defaultPolicy` a page could have markup approved as harmless, then use it to start a frame.
   - **Only named ways in are allowed** (`innerHTML` and the like). `document.write` takes markup in pieces that each look harmless, and XML can hide a tag in an entity.

   `extension-kit.spec.ts` tries 33 ways around it. Some limits of Trusted Types remain:
   - It doesn't cover markup in the page's own HTML. So a package should be **one script file that our page loads**, not an HTML file.
   - A browser without Trusted Types keeps the gap, so admin review of uploads still matters.
3. **The app's own CSP has a job too.** The frame can navigate itself, carrying data in the address. The site's `_headers` (and `frame-src` in the Mac app) is what stops that; Vite's preview server has no such headers, and there it got out.
4. **In the Mac app the frame can post to Tauri's native message handler.** Tauri refused the call, because the frame doesn't have the app's invoke key. Keep a test for this when Tauri is upgraded.
   Everything else in the hostile page was blocked there too, in a release build: cookies, storage, the app's page, network requests, popups, and navigating away with data in the address.
5. **An idle page could read what you type elsewhere.** `inert` doesn't stop it calling `focus()`. In Chromium a hostile idle card caught text typed into an ordinary note; in iOS Safari it caught text typed into another extension. Headless WebKit showed neither. Two rules close it in what we tested:
   - While an extension is in use, the others are unloaded. Focus moving from one frame to another is invisible to the app, so it can't be caught any other way.
   - An extension that takes focus while idle is stopped until reload, and the keyboard goes back where it was. This reacts after the fact, so a key could still slip through; none did in the tests.
   - Whether an idle page may run changed again: see "Running while you're only looking" below.
6. **The board can't see a text cursor inside a frame**, so on a phone the keyboard covered the field being typed in. The page now reports where its field is, limited to its own card, and the board pans to it. The page we put around every extension does this for it.

## Using one together

An extension should feel like a small app that several people share. There are two ways for its page to share something, plus a clock.

**Saved values: `dn.set({ name: value }, summary)`.** For anything that should still be there tomorrow.

- Each value is a field of its own on the card (`ext_<name>`), saved and synced separately, like a table's cells. Two people changing different values at the same moment both keep their change. Values that only make sense together should be saved as one.
- Two people changing the *same* value at the same moment: the last one wins. Two "+1" presses at once can count as one.
- Undo takes back only what you changed yourself, and only as far as the last change someone else made to that value.
- At most 64 values and 32 KB per card. The server refuses more than twice that, and refuses these fields on any other type of card.
- Quick use saves at once. A page that saves in a loop slows to one save every two seconds, so it can't use up the day's free database writes. Its latest value is always kept.

**Live messages: `dn.broadcast(message)` and `dn.onMessage(message, from)`.** For cursors, drawing as it happens, and games.

- They go through the board's existing live connection to everyone else with the card open, and are never saved. Someone who opens the card later doesn't get them.
- Only someone who's using the card and can edit the board can send. Everyone looking at it receives them.
- `from` tells senders apart. It isn't a name, and doesn't match `dn.me.id`.
- Messages go out together every 50 ms, up to 8 KB at a time. What doesn't fit is dropped. The server passes on at most 30 of these a second per person, and checks who may send and receive at most once a second, so someone removed from the board stops getting them within about a second.

**The clock: `dn.now()`.** The server's time, so a shared timer ends at the same moment for everyone, even when someone's clock is wrong. The `timer` test page saves when the timer *ends*, not each second, so a whole run costs a save or two.

### Running while you're only looking (proposed)

The earlier decision was that a page runs only while it's in use. That would freeze a shared timer or game for everyone who's watching. Instead, running while visible becomes a permission of its own, given per extension by the admin who approves it. An extension without it shows its summary until it's used.

The limit of 8 at once stays, and so does stopping one that takes the keyboard while idle. While you use one extension, the others on your screen still pause. The prototype lets every page run while visible; the permission itself comes with the approval step.

### Cost on the free plan

- **Saved values** are ordinary card saves, limited as above. The free plan allows 100,000 written rows a day.
- **Live messages** use no database writes. Cloudflare counts 20 incoming messages as one request, out of 100,000 a day, and doesn't count outgoing ones. One person sending constantly uses about one request a second, or 3,600 an hour: four people playing for three hours use about 43,000. While messages flow, the once-a-second check also reads a few database rows.
- A room that's open and busy counts towards Cloudflare's daily running time, whether or not an extension is using it.

Going over the limit isn't billed. Live updates and other requests fail until midnight UTC.

## Publishing, and where extensions are served

How to build one: [building-extensions.md](building-extensions.md). How to publish: [publishing-extensions.md](publishing-extensions.md). It's off until a site sets `EXTENSIONS_URL`.

Rule 11 in `CLAUDE.md` says uploaded files never run as pages. The one exception is an extension an admin has approved, under these rules:

- **A separate address.** A second, small Worker (`apps/server/src/extensionHost.ts`) serves the pages, never the address that has the app or its API. Its code only reads published files, and it has no database, secrets or sessions. A page that escapes its frame still finds no one's session or boards there.
- **Our page, their script.** An extension is one script file. The page around it is ours, so an extension can't bring markup that gets past Trusted Types (see 2 above). The frame stays sandboxed, without `allow-same-origin`.
- **Approved once.** Later versions go live by themselves, so the friend building one isn't held up. That means trusting its owner, not each version. Approval covers everything an extension can do, including seeing who's using it (`dn.me`) and sending notifications. There are no separate permissions.
- **Off means off.** The Worker checks a marker file for every page it serves, so turning an extension off stops it without waiting for the app to notice.
- **Addresses don't get reused.** Each version's address is the hash of its code, so a cached copy is never the wrong version.
- Every other uploaded file is still only a download.

Its address ends in `oreothehyena.workers.dev`, like the app's old one. Browsers treat those two as the same *site* but different *origins*. Session cookies belong to one host only, the sandbox gives the page no origin of its own, and its rules block every request, so it still can't use a session there.

**Free plan:** opening a card is one request, plus one the first time for each version's code. An open board that shows an extension asks for the list once a minute while it's in front: about 500 requests for an eight-hour day, out of 100,000.

Not covered: view-only share links show the placeholder, not the extension.

## Notifications at a saved time

`dn.notify` (`extensionNotify.ts`) saves a time, and the server sends the notification. No extension code runs for it, so it works with DoggyNote closed.

- **People choose it themselves, per card** ("Notify me"). The extension can't pick who is told, and isn't told who follows it.
- **The page is never trusted with it.** The card passes on `dn.notify` only while it's in use, and limits how often: ten at once, then one every ten seconds. The server checks that the sender can edit the board and that the extension is approved and on.
- **Checked again as it's sent** (`followedCard`): the card and its board are still there, the person still follows it and can open it, and the extension is still on.
- **"Notify me" shows only where it can do something:** when the live version's code uses `dn.notify`, which the server checks as it's published, or when this person already chose it.
- **The title is the extension's name**, so its text can't pass for DoggyNote or someone else.
- **Cost:** two database writes, plus one for each person who follows the card.
- **Not covered:** the Mac app has no push. People who can only view a board aren't offered it, because they have no card menu; the server would allow it.

## Running in the background (decided, not built)

A saved time already covers "notify at 15:00". This is for what's left, such as a running timer shown while the card isn't on screen.

For running timers and notifications, an extension on a board can ask to run in the background.

- **Each person decides for themselves**, per board and extension, and can take it back. It runs only for people who approved it, whether or not that board is open. Everyone else sees the card's summary. It stops when someone loses access to the board, or the extension is removed or switched off.
- **It runs as a worker, not a page.** A worker has no page, so it can't take the keyboard. In a quick test (headless WebKit and Chromium, not in this branch), a worker inside a sandboxed frame kept its timers running and couldn't reach the network, storage, cookies or WebRTC, and typing in the app was untouched. It still needs checking in the Mac app and iOS Safari.
- **DoggyNote does the visible part.** The extension says "a timer started at 14:05" or "notify at 15:00"; the app draws the running time and shows the notification. The worker can't show one itself.
- **It can't change shared data.** Several people may be running the same code at once, so each change would be made several times. The same goes for an idle page: it can only show changes, not make them.
- **DoggyNote open on another board:** the worker keeps running. macOS paused the test app's page while its window was covered. Tauri's `backgroundThrottling: "disabled"` should prevent that on macOS 14 and later, but it's untested, and so is its battery cost. Phones will still pause it.
- **DoggyNote closed:** no extension code can run on that device. The server keeps the times the extension already asked for and sends the notification itself. It doesn't run extension code for this, because a saved time does the job. Running code there is a separate, later option (below).
  - Phones and browsers get these by web push (on iPhone, only once DoggyNote is on the Home Screen).
  - The Mac app quits when its window closes, so it would miss them. It would have to stay running in the menu bar, or use Apple's push service.
- **One notification per person.** The same person may have DoggyNote open on several devices, so the server decides who has been told.

This joins background running to the reminders step: they need the same saved times and the same notifications.

## Running on the server (proposed, not agreed)

Saved times cover "notify me at 15:00" and running timers. They can't cover an extension that has to make a decision while everyone's app is closed, such as checking several entries before choosing whom to notify. For those, an extension could include a server part, run in Cloudflare's [Dynamic Workers](https://developers.cloudflare.com/dynamic-workers/). This changes the earlier decision that the server never runs extension code, so it needs the maintainer's agreement. Nothing here has been tried yet.

- **An admin approves one exact version.** The server saves that code's fingerprint (SHA-256) and runs nothing else. Any change needs a new approval.
- **Approval, not signing, for now.** A signature proves who made the code and that it hasn't changed; it doesn't prove it's safe. It becomes useful if extensions are shared between DoggyNote servers.
- **It gets almost nothing.** No internet (`globalOutbound: null`), no database, storage or secrets, a short CPU limit, and a time limit kept by our own code. It's handed only its own extension's data on that board.
- **It can only ask.** It returns "notify this person, with this text". DoggyNote checks that the person approved the extension and can still open the board, limits how often, and sends the notification.
- **Cost:** Dynamic Workers need Cloudflare's [paid Workers plan](https://developers.cloudflare.com/dynamic-workers/pricing/). DoggyNote runs on the free tier today.

Saved times and push come first; they're needed either way.

## Speed

32 cards at 1600×1000, headless, on one Mac. Milliseconds per frame while panning / zooming, 95th percentile:

| Live frames | WebKit | Chromium | Chromium memory |
|---|---|---|---|
| 0 (notes) | 18 / 18 | 16.8 / 16.7 | 460 MB |
| 4 | 18 / 18 | 16.7 / 16.7 | 550 MB |
| 8 | 18 / 18 | 16.7 / 16.7 | 641 MB |
| 16 | 17 / 19 | 16.7 / 16.7 | 696 MB |
| 32 | 18 / 22 | 16.7 / 16.7 | 740 MB |

The Mac app (release build, real 1400×900 window, the same 32 cards) held 60 frames a second at every level:

| Live frames | Pan / zoom | Slowest frame |
|---|---|---|
| 2 | 17 / 17 | 18 |
| 8 | 17 / 18 | 18 |
| 16 | 18 / 18 | 19 |
| 32 | 18 / 18 | 21 |

Memory there, for all the app's processes together (window in the background): 137 MB with 1 live frame, 141 MB with 8, 148 MB with 16, 160 MB with 32.

These pages are small and idle; a busy extension costs more. Memory is the limit before frame time. The cap is 8 for now.

## Not checked yet

- A physical iPhone. The iOS 27.3 simulator (Safari, real touch and on-screen keyboard) was used for tapping, typing and keyboard theft.
- Android, beyond Playwright's Pixel profile.
- Keyboard theft in the Mac app's own window.
- DNS lookups as a way out. The test couldn't see lookups even from the app's own page, so it showed nothing either way.
