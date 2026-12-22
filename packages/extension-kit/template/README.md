# A DoggyNote extension

A small app that runs in a card on a board.

- `index.js` is where it starts. It can import other files and npm packages.
- `extension.json` has its id (which can't change once published), name and height.
- `dn.d.ts` describes `dn`, which saves and shares. Your editor reads it.

From the DoggyNote folder:

```bash
pnpm extension:dev path/to/this/folder
```

The full guide, including publishing: https://github.com/FoxHyena/DoggyNote/blob/main/docs/building-extensions.md
