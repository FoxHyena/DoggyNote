# Extensions: step 1 prototype

Question: can a board run someone else's web page inside a card, quickly and without giving it anything it shouldn't have?

Nothing here reaches users. The test pages are served, and the `extension` card type accepted, only where `DEV_DIAG=1` (never set in production). The app draws the card only with `VITE_PROTO_EXTENSIONS=1` or `localStorage['doggynote.proto.extensions'] = '1'`; otherwise it's the usual unknown-card placeholder.

## How it works

- `ExtensionCard.tsx` loads the page in `<iframe sandbox="allow-scripts">`, so it has an origin of its own: no cookies, storage or access to the app.
- The page talks to its card over a `MessagePort`. It gets the theme and its own data. It can write (32 KB at most) only while the person is using the card.
- Double-click or double-tap to use it; Escape or a press on the board to leave. One session of use is one undo step.
- A cap on live frames (`claimFrame`). Cards over the cap show their text summary. The one being used always runs.

## What we learned

1. **An idle frame needs a cover over it.** `inert` and `pointer-events: none` stop the mouse, but WebKit still sent real touches into the frame, and the board never saw them. Simulated swipes in Playwright hid this; real taps showed it.
2. **The sandbox and CSP alone don't stop the page reaching the internet.** WebRTC isn't covered by `default-src 'none'`. Removing it from the page isn't enough, because a script in a `srcdoc` child frame gets a fresh copy: packets left the browser in both engines.
   Trusted Types (`require-trusted-types-for 'script'; trusted-types 'none'`) closed that route in the versions tested. It also forbids `innerHTML` in extensions.
   - It doesn't cover markup in the page's own HTML. So a package should be **one script file that our page loads**, not an HTML file.
   - A browser without Trusted Types keeps the gap, so admin review of uploads still matters.
   - DNS lookups (`dns-prefetch`) weren't tested.
3. **The app's own CSP has a job too.** The frame can navigate itself, carrying data in the address. The site's `_headers` (and `frame-src` in the Mac app) is what stops that; Vite's preview server has no such headers, and there it got out.
4. **In the Mac app the frame can post to Tauri's native message handler.** Tauri refused the call, because the frame doesn't have the app's invoke key. Keep a test for this when Tauri is upgraded.
   Everything else in the hostile page was blocked there too, in a release build: cookies, storage, the app's page, network requests, popups, and navigating away with data in the address.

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

Memory wasn't measured there. These pages are small and idle; a busy extension costs more. Memory is the limit before frame time. The cap is 8 for now.

## Not checked yet

- Real iPhones and Android phones (only Playwright's phone profiles).
- Typing in an extension with the phone's keyboard open.
- Memory in the Mac app.
