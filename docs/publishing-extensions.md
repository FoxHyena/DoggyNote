# Publishing an extension

One command puts a new version live. An admin approves each extension once, not each version.

## First time

1. In DoggyNote, open **Account → Extensions** and make a publish key. It's shown once.
2. Put these two files in a folder:

   `extension.json`
   ```json
   { "id": "counter", "name": "Counter", "height": 160, "main": "index.js" }
   ```

   `index.js`
   ```js
   const add = document.createElement('button')
   add.onclick = () => dn.set({ count: (dn.data.count ?? 0) + 1 }, `Count: ${(dn.data.count ?? 0) + 1}`)
   dn.on = () => { add.textContent = `Count: ${dn.data.count ?? 0}` }
   document.getElementById('app').append(add)
   ```
3. From the DoggyNote folder, run:

   ```bash
   DOGGYNOTE_EXTENSION_KEY=dn_ext_… pnpm extension:publish path/to/folder
   ```
4. Ask an admin to approve it in **Account → Extensions**.
5. Add it to a board from **Smart card**.

After that, only step 3 is needed. Open boards pick up a new version within a minute, and keep the card's saved values. Someone using the card at that moment gets it when they finish.

The command is one file that needs only Node (`apps/server/scripts/publish-extension.mjs`), so it can be copied to a home server or CI. Set `DOGGYNOTE_URL` to publish to another DoggyNote.

## What goes in

- **`id`**: 2 to 40 small letters, digits or dashes. It belongs to whoever published it first, and can't change.
- **`name`** and **`height`** (60 to 800, 160 if left out). Changing them needs only a publish; cards already on a board keep the height they were added with.
- **`main`**: one plain script, 1 MB at most (`index.js` if left out). Several files or a framework need bundling into one script first.

It runs in an empty page with `<main id="app">`, the theme's colours as CSS variables (`--text`, `--panel`…), and `dn` for saving and sharing. `innerHTML`, network requests and browser storage are blocked. [extensions-prototype.md](extensions-prototype.md) explains `dn` and the limits.

## Looking after them

In **Account → Extensions**:

- **Go back:** the owner or an admin can pick any of the last 20 versions. The next one published goes live as usual.
- **Turn off** (admins): the page stops being served at once, and open boards drop it within a minute. Cards keep their saved values and show their last summary. New versions wait until it's turned back on.
- **Lost a key?** Replacing it stops the old one. A key works for a year, can publish only its owner's extensions, and stops when they change their password.

Approving an extension means trusting its owner with later versions too: nobody reviews those. The sandbox is what limits them.

## Turning it on for a site

Off until `EXTENSIONS_URL` is set. Once, by the maintainer:

1. From `apps/server`, run `pnpm exec wrangler deploy -c wrangler.extensions.toml`. This creates the separate address, on the free plan.
2. Set `EXTENSIONS_URL` under `[vars]` in `wrangler.toml` to the address it prints, without a trailing slash.
3. Check that the same address is in `frame-src` in `apps/web/public/_headers` and `apps/desktop/src-tauri/tauri.conf.json`.
4. Release. From then on each release updates both Workers.
