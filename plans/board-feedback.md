# DoggyNote board feedback

Reviewed implementation plan · November 30, 2026

Ship the two reported bugs and the Markdown readability fix first. Build checklist planning before row-level arrows so both can use the same task identity and layout. Introduce smart cards with two concrete sources. The profile colour change can ship independently.

## 1. Keep people on a board when an invitation closes

**Finding.** Accepting an edit invitation creates a board grant tied to the invitation token. Expiry already blocks new joins while existing members retain access. Turning the link off also revokes those grants. Authorization, the shared-board list and the owner’s member list all consult the link. Existing tests explicitly require this behaviour. [Sharing routes](../apps/server/src/shares.ts) · [Access queries](../apps/server/src/access.ts) · [Current browser expectations](../apps/web/e2e/access.spec.ts)

**Change.** Give edit links the action **Stop new joins** and the explanation “People who already joined keep their access.” Let the owner manage those people in **Members**. For public view links, use **Turn off public link**. A signed-in member returning through a closed invitation should have a route to their board through Shared boards. Someone without access gets a closed-invitation message.

The screenshot also shows **Copy** on an expired invitation. Offer **Create new invitation** there, prefilled with the previous scope and signup setting, so the owner can send a working link.

**Delivery.** Preserve each accepted grant’s original role, inner-board scope and invitation history. Close redemption and signup together, retain the database guard against concurrent closure, and make repeated accepts idempotent. Preserve only previously effective grants at rollout. Use a versioned action for updated clients and preserve the promise shown by older Mac clients. An invitation closed under the new action must stay closed and retain its members on a retry from either client.

Show one member per person. Removing someone should remove grants made on that board, explain any access inherited from elsewhere, and prevent a removed person from rejoining on the same invitation they redeemed. A new invitation can grant access again. Keep separate grants’ permissions and scopes intact when computing effective access. [Atomic redemption guard](../apps/server/migrations/0005_access.sql) · [Existing owner controls](../apps/web/src/ui/ShareDialog.tsx)

**Prove it.** With owner, joined member and newcomer sessions open, close an invitation. The member can edit and reopen exactly the previously shared boards. The newcomer cannot accept or sign up. Check concurrent signup, public viewer and asset access after public-link closure, explicit removal during live and offline edits, and pre-upgrade revocations.

## 2. Keep the board still when burying a sticker

**Finding.** Bury soft-deletes the selection, clears it, and animates a copy of the sticker into Buried bones. The command has no direct Zoom to fit call. The selected sticker and its floating controls disappear together. The context menu can return focus to the sticker just before deletion. On touch, selecting a sticker can also end a note edit and start a return to an earlier camera position. Previous mobile QA explicitly deferred this report. [Bury command](../apps/web/src/state/actions.ts) · [Context menu](../apps/web/src/ui/CardContextMenu.tsx) · [Canvas](../apps/web/src/canvas/Canvas.tsx) · [Mobile QA](../docs/qa/mobile/README.md)

**Observed in Chromium.** Starting at 400% zoom, activating the focused Bury button moved keyboard focus to the page body. The board transform, page scroll and native viewport scale stayed identical before and after deletion.

In a Pixel 7 touch emulation, opening a note took the camera from 65% to 129%. Tapping the adjacent sticker dismissed the editor and returned the board to 65%. Burying the sticker then left the camera at 65%. This reproduces a visible jump during the workflow and locates it at sticker selection. An installed iPhone still needs a separate check for the exact reported sequence.

**Change.** Keep the point under the user’s hand fixed through Delete, Bury and Undo. When the disappearing control owns keyboard focus, return it to a stable board target with scroll suppressed and without invoking the board-entry shortcut that reveals the first card. Preserve unrelated focus. If a sticker gesture interrupts note editing, let that deliberate gesture take ownership of the camera. Fix the path shown by the trace. Forcing a saved zoom after every deletion would fight an intentional pan or pinch.

**Prove it.** Start panned and zoomed into a large board. Record camera position, scale, native viewport, scroll and focused element before sticker selection and after dismissal and Undo. Cover keyboard Delete, toolbar Bury, context menu, the last sticker, and touch immediately after editing a note. Include an installed iPhone home-screen run alongside browser coverage.

## 3. Make Markdown quotes readable on coloured cards

**Finding.** A card already computes contrasting text for its own fill. The rendered quote overrides that choice with global muted text and border colours. The editor uses a global border and fades the entire quote line. This explains why an otherwise readable blue card has a faint quote. [Reader and editor styles](../apps/web/src/index.css) · [Card colour resolution](../packages/theme/src/tokens.ts)

Using a blue pixel sampled from the attached image as the background, the configured muted text calculates to 1.96:1. The existing white card ink calculates to 5.22:1. These are estimates from the screenshot. The release check uses the rendered card’s actual colours.

**Change.** Use the card’s resolved foreground for the quote. Keep its visual identity through indentation and a narrow rule derived from the same foreground. Give shared Markdown in comments and chat an appropriate surface fallback. Match the reader and editor, including visible Markdown markers.

**Prove it.** Check text at 4.5:1 and the rule at 3:1 against the actual fill in both themes. Test the screenshot’s saturated blue, near-threshold custom colours, every preset, nested quotes, the public viewer and a PNG export. Measure the composited colours so opacity cannot silently undo the fix.

## 4. Add dates and priority to checklist items

**Finding.** A checklist row has a stable ID, text, completion state and completion time. Its editor currently saves the checklist content as a single sync field. Storing planning metadata in that same write would let another person ticking a box overwrite a date. [Checklist model](../packages/core/src/model.ts) · [Checklist editor and completion](../apps/web/src/cards/TodoCard.tsx)

**Change.** Add **Schedule**, **Due** and **Flag** under a row’s details control, accessible by keyboard and tap. Schedule is the day you intend to work on a task. Due is the deadline. Show only the details that someone set. Render dates as calendar days so collaborators see the same date across time zones. A flag has a named state as well as an icon. Completed tasks retain their dates and stop showing overdue emphasis.

**Delivery and proof.** Store each property independently by stable row ID alongside the card, following the table field-sync pattern. Validate dates, allow either date to be cleared, and preserve row order. Verify legacy edits, concurrent check-off and date changes, offline replay, reordering, clear-completed and Undo, copy and paste, read-only rendering and agent proposal schemas. The first release covers checklist items, with reminders and notifications left for a separate product decision.

## 5. Snap arrows to individual tasks

**Finding.** Arrows attach to card rectangles and side midpoints. The connection command also treats an ordinary connection between the same pair of cards as an existing line. Changing only the arrowhead’s position would cause a second arrow to another row to move the first one. [Connection command](../apps/web/src/state/actions.ts) · [Drawing and preview](../apps/web/src/canvas/Connections.tsx)

**Change.** Keep each parent card ID and add an optional item ID at either end of an ordinary arrow. In Connect mode, highlight the targeted row and its left or right edge. The list header and card border remain whole-card targets. Offer a tap or keyboard row choice using the task text. Keep checkbox and text-edit gestures available outside Connect mode.

**Delivery and proof.** Use the same endpoint resolution for preview, saved lines and export. Include item IDs in duplicate detection. Invalidate visible row measurements after reorder, wrapping, date changes and folding. A hidden or missing row draws to its checklist or collapsed container, with its identity retained for expansion or Undo. When zoomed far out, use the existing coarse card geometry. Verify two arrows between the same cards, duplicate task names, completion sorting, deletion and undo, board moves, clipboard, public views and large-board panning. Keep the existing direction and meaning of chat-context lines.

## 6. Introduce a smart-card source chooser

**Finding.** The toolbar, board paste and share-to-Inbox capture know about movies individually. Movie search, metadata, posters and Watched state already work. They provide the first source for a shared creation flow. [Toolbar](../apps/web/src/ui/Toolbar.tsx) · [Board paste](../apps/web/src/canvas/paste.ts) · [Capture](../apps/web/src/Capture.tsx) · [Movie card](../apps/web/src/cards/MovieCard.tsx)

**Change.** Add **Smart card** to Add, with **Movies & TV** and **Conventions** as the first choices. Keep a recognized URL a one-step paste. Share source selection, URL recognition, search and lookup across entry points. Each source controls its own card content and actions. Retain the existing movie card format, including its IDs, poster and Watched state. Carry the intended canvas position or column slot through the picker. Canceling leaves no empty card.

**Prove it.** Test mouse, keyboard, mobile Add, drop into a column, paste and share-to-Inbox. Include an existing movie, a slow or failed lookup, an unsupported URL falling back to a link, and a late search response after switching sources. Ordinary card creation should take the same number of actions it takes today.

## 7. Make cons.fyi useful on a planning board

**Finding.** The live current feed returned 77 edition records during investigation. One was NordicFuzzCon 2027, with a stable edition ID, dates, venue, time zone and official URL. The current index includes only seven days of past events. Per-edition records also cover older conventions. Some entries use FanCons data subject to upstream terms. [Published feeds and data model](https://github.com/consfyi/data#output) · [Example edition](https://data.cons.fyi/events/nordicfuzzcon-2027.json) · [Upstream license](https://github.com/consfyi/data/blob/main/LICENSE)

**Change.** Search for an upcoming convention by name or paste its edition URL. Show the edition name, inclusive date range, venue or online location, cancellation status when relevant, and links to cons.fyi and the organizer. Save a small snapshot by edition ID. Refresh on request, show when the information was checked, and retain the last good details through outages or delisting. Keep the card useful in read-only boards, offline and on older desktop clients with a normal link fallback.

**Delivery and proof.** Cache the public index on the Worker and resolve a specific pasted edition directly. Verify upstream reuse conditions for search, caching and shared snapshots before enabling the relevant records. The source-link flow can ship independently. Test same-name editions in different years, historical links, virtual venues, cancellations, missing data and offline reopening. Adding a convention is a board action and makes no change to anyone’s attendance on cons.fyi.

## 8. Let people choose their Look here colour and avatar ring

**Finding.** Collaboration colours are computed from a user-ID hash over six existing theme colours. The ping uses that choice, and an uploaded photo fills the avatar, covering its coloured background. [Presence colours and editor awareness](../apps/web/src/state/realtime.ts) · [Avatar styles](../apps/web/src/ui/avatar.css) · [Collaboration overlay](../apps/web/src/ui/Collaboration.tsx)

**Change.** Add **Collaboration colour** beside the profile photo. Offer **Automatic** and six named swatches, with a preview of the person’s actual avatar ring and a Look here ping. Draw a ring that remains visible around photos and initials. Give keyboard focus its own outline. Use the chosen colour consistently for that person’s ping, cursor, selection and editor caret. Names remain visible if friends choose the same colour.

**Prove it.** Store an optional validated preference on the account and propagate it through the existing profile and presence updates. Verify another signed-in device, an already-open shared editor, reconnect, reset to Automatic, both themes, and two people choosing the same swatch. Saving a colour should preserve the rest of the profile.

## Release sequence and review

1. Ship the quote fix and the verified sticker focus correction as small canvas changes. Put sharing in its own release with migration and old-client coverage.
2. Ship checklist dates and flags, then row-level arrows. Test both features together on a collaborative board where completed tasks move or fold.
3. Deliver the smart-card chooser with movie parity, then enable the convention provider with its own fixtures and source checks. The profile-colour change can ship alongside any of these as an independent change.

Use the repository’s unit and browser test gates for each implementation batch, including WebKit, Chromium and touch input where relevant. Compare light and dark desktop and phone previews. Three subagents reviewed the draft for access and sync, canvas behaviour, and product and integration design. Their revisions are incorporated above.
