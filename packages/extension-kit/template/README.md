# A DoggyNote extension

A small app that runs in a card on a board.

- `index.js` is where it starts. It can import other files and npm packages.
- `extension.json` has its id (which can't change once published), name and height.
- `dn.d.ts` describes `dn`, which saves and shares. Your editor reads it.

From the DoggyNote folder:

```bash
pnpm extension:dev path/to/this/folder
```

The guides: https://notepad.dog/docs/build-an-extension, then https://notepad.dog/docs/publish-an-extension
