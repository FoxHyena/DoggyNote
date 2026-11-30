# Board feedback verification

The final production web build passed 44 focused Playwright cases covering the eight feedback items. The checks used desktop Chromium and WebKit and their phone projects. Earlier batches also exercised tablet gestures. All 695 unit and integration tests passed, along with workspace typechecking.

The full browser suite began before the review fixes were complete. It recorded 1,564 passes, four passes on retry, 12 failures and 17 skips. All 12 failures passed when rerun from Playwright’s failure list against the final build and a fresh local Worker database. The final build also passed repeated two-author editing and profile-colour propagation checks. The full suite has not been rerun from scratch on that build.

## Previews

| | Light | Dark |
| --- | --- | --- |
| Exported board with a quote, task dates and a row arrow | [Light PNG](board-light.png) | [Dark PNG](board-dark.png) |
| Desktop profile colour controls | [Light desktop](desktop-light.png) | [Dark desktop](desktop-dark.png) |
| Phone profile colour controls | [Light phone](phone-light.png) | [Dark phone](phone-dark.png) |

The exported board checks sample the quote rule and the filled arrowhead in the downloaded PNG. The public viewer checks text and rule contrast on all seven card presets, custom blue and a grey near the foreground-colour threshold.

Sticker deletion passed in iPhone and Pixel browser emulation. The paired physical iPhone was unavailable for the installed home-screen check. Convention catalog tests used a local provider fixture. The default installation accepts cons.fyi edition links. Catalog search and stored snapshots require the installation to enable the data feed under its upstream usage terms.
