# Publishing an extension

One command puts a new version live. An admin approves each extension once, not each version.

This is the full reference. The guide on the site is https://notepad.dog/docs/publish-an-extension, from `apps/web/src/docs/content/publish-an-extension.json`. When something here changes, change it there too (except [Turning it on for a site](#turning-it-on-for-a-site), which is only here).

Building one: [building-extensions.md](building-extensions.md).

## First time

1. In DoggyNote, open **Account → Extensions** and make a publish key. It's shown once.
2. From the DoggyNote folder, run:

   ```bash
   DOGGYNOTE_EXTENSION_KEY=dn_ext_… pnpm extension:publish path/to/folder
   ```
3. Ask an admin to approve it in **Account → Extensions**.
4. Add it to a board from **Smart card**.

After that, only step 2 is needed. Open boards pick up a new version within a minute, and keep the card's saved values. Someone using the card at that moment gets it when they finish.

Set `DOGGYNOTE_URL` to publish to another DoggyNote. To publish from CI or a home server, copy `packages/extension-kit` there, run `npm install` in it, and then `node publish.mjs path/to/folder`.

## What goes in `extension.json`

- **`id`**: 2 to 40 small letters, digits or dashes, starting with a letter. It belongs to whoever published it first, and can't change.
- **`name`** and **`height`** (60 to 800, 160 if left out). Changing them needs only a publish; cards already on a board keep the height they were added with.
- **`permissions`**: what it needs an admin's OK for: `"name"`, `"notify"` or both ([what they do](building-extensions.md#asking-for-more)). A version that asks for something new goes live without it until an admin chooses **Allow** in **Account → Extensions**.
- **`main`**: where the code starts (`index.js` if left out). With everything it imports it can be 1 MB.

## Looking after them

In **Account → Extensions**:

- **Go back:** the owner or an admin can pick any of the last 20 versions. The next one published goes live as usual.
- **Turn off** (admins): the page stops being served at once, and open boards drop it within a minute. Cards keep their saved values and show their last summary. New versions wait until it's turned back on.
- **Lost a key?** Replacing it stops the old one. A key works for a year, can publish only its owner's extensions, and stops when they change their password.

Approving an extension means trusting its owner with later versions too: nobody reviews those. The sandbox is what limits them.

## Turning it on for a site

On for notepad.dog: `EXTENSIONS_URL` is set in `apps/server/wrangler.toml`. To turn extensions off everywhere, remove that line (and its test) and release.

For another site, once, by the maintainer:

1. From `apps/server`, run `pnpm exec wrangler deploy -c wrangler.extensions.toml`. This creates the separate address, on the free plan.
2. Set `EXTENSIONS_URL` under `[vars]` in `wrangler.toml` to the address it prints, without a trailing slash.
3. Check that the same address is in `frame-src` in `apps/web/public/_headers` and `apps/desktop/src-tauri/tauri.conf.json`.
4. Release. From then on each release updates both Workers.
