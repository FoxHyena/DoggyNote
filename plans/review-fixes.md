# DoggyNote review fixes

Baseline: d71fef14. Covers the code review and both independent UX assessments.

| Batch | Changes | Acceptance checks |
| --- | --- | --- |
| Local work and media | Finish and flush edits before signing out. Preserve queued edits, recovery copies and image bytes if uploading fails. Allow unrelated writes to sync when an image fails, holding dependent objects until the image is ready. Pin the destination of a photo batch before decoding. Report failed imports and restore Quick Capture after a failed paste. Retry failed IndexedDB startup. | Offline sign-out keeps work available. An unrelated note reaches the server during an image failure. Navigating during import keeps photos on the intended board. Both import paths explain errors. Storage can recover after retry. |
| Board interaction | Create and focus notes at an editable zoom on desktop. Respect keyboard focus in canvas panels and browser zoom outside the canvas. Provide a short route to the canvas, restore card focus on keyboard exit, and support native activation and accessible command names in both formatting bars. Make the covered phone dock inert. Clarify and confirm permanent deletion. Keep phone header targets at least 44px wide and make the Fetch placeholder legible in both themes. Improve access to secondary tools and recovery on shorter screens. | Exercise mouse, keyboard and touch at desktop and phone widths, normal and overview zoom. Verify actual saved text, focus order and placement, confirmation and cancellation, touch target bounds and contrast. |
| Shared boards and export | Reconcile complete viewer snapshots, including removed objects and nested boards. Give shared board tiles native keyboard navigation. Export a selected column child at its measured position without siblings or column decoration. Avoid extra sync when closing save details. | Check removal while a viewer stays open, keyboard navigation, PNG pixels and bounds for individual and mixed selections, and request counts on closing save status. |
| Server, connector and clipper | Scope author queries to readable boards and private ownership. Avoid repeating unchanged profile payloads on every sync page while preserving older clients and profile renames. Scope and paginate agent board reads in SQL. Avoid reading board contents for explicit upload coordinates. Resolve retried image proposals using the original client intent. Reuse clipper previews and destination lists while keeping permissions and saved destinations current. | Test legacy clients, access changes, profile renames, private comments, cursor boundaries and duplicate requests with changing board layout. Check clipper preparation and retry with a slow or unavailable board list. |
| Review and verification | Review the plan before edits. Review each implementation batch with an independent subagent, resolve findings, then run unit, type, build, browser and extension checks. | Record test results, visual evidence and any external verification limits. |

### Plan review decisions

- Flush the active editor before inspecting the outbox. Bound the final sign-out sync and retain recoverable edits and images if it cannot finish.
- During partial uploads, defer records that refer to a pending image, including their dependent changes. Continue sending independent records.
- Use a profile revision that older clients can omit. Scope each SQL page before applying its cursor, and deduplicate image retries by the placement the caller requested.
- Include keyboard-only and short-viewport checks. Count everything affected by emptying the trash and verify cancellation, focus restoration and phone action reachability.

### Changes from implementation review

- A second reviewer found that a late cookie change in another tab could send queued work under a different account. Authenticated editor requests now identify the expected account. The Worker checks this before running the request, alongside its normal authentication.
- Image retry review covered partial folder transfers, missing local renditions and imports that finish after navigation. Queued image data stays recoverable. The connector keeps successful transfers available for retry before proposing the folder.
- The export review caught two differences between a live column and its flattened PNG. Selected children now retain their measured position and their column’s stacking order. Pixel checks cover both.
- The clipper refreshes board access after a rejected save and keeps the prepared preview. Draft summaries share an IndexedDB transaction with the image record, so status updates can read the summary alone. Existing drafts are supported.
- Keyboard review covered blank-canvas double-click at overview zoom, Escape from a focused formatting button, WebKit keyboard navigation and focus after confirmation.

- Quick Capture now records an account-bound receipt in the same transaction as Inbox creation. A retry after a lost acknowledgement can recognize a previously saved card even if the user has since edited, moved or deleted it.

### Rollout and coverage

Apply server migrations `0025_scoped_reads.sql` and `0026_quick_capture.sql` in order, then deploy the updated Worker before distributing the updated cross-origin desktop client or connector. Older clients can omit the expected-account and profile-revision fields. Historical image proposals did not record whether the user chose the placement manually. A cross-version retry can return an existing proposal only when the reconstructed original request matches its stored hash exactly.

Browser sign-out requires a server acknowledgement because the browser session uses an HTTP-only cookie. If the acknowledgement is lost, the user can retry. Retained work reopens under the same account. Existing local data without a verifiable owner remains preserved and isolated.

The four representative screenshots show [desktop formatting in dark mode](../docs/qa/review-fixes/desktop-formatting-dark.png), [desktop deletion confirmation in light mode](../docs/qa/review-fixes/desktop-deletion-light.png), [phone Add in dark mode](../docs/qa/review-fixes/phone-add-dark.png) and [phone selection in light mode](../docs/qa/review-fixes/phone-selection-light.png).

### Verification

- All 706 unit and integration tests passed. Workspace typechecks, the production web build, Worker dry-run bundle and Chrome extension packaging passed.
- The functional browser matrix covered 1,657 cases on desktop Chromium and WebKit, phone Chromium and WebKit, and tablet WebKit. All 1,640 runnable cases passed across the shards and post-fix rerun. The project skipped 17 cases. Three cases passed on a configured retry. One Chromium shard exposed a separate legacy image with missing metadata during photo repair. The fix passed both engines with an explicit malformed-card fixture and passed the rerun of the failed shard case.
- Both Chrome extension end-to-end tests passed with a real extension service worker. They covered a delayed board list, an unavailable destination, image retry, worker restart, and a save that retained the preview and reused the destination list.
- Desktop account tests used the browser-based Tauri bridge fixture, including a simulated locked Keychain. Phone and tablet checks used touch emulation. Production deployment and physical-device testing were outside this implementation.
- All six Chromium performance checks passed with the functional runners stopped. On the 1,000-card, 300-image board, 42 cards were mounted at 100% zoom, p95 pan frame time was 16.7 ms, and measured JavaScript heap was 20 MB.
