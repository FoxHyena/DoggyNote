# Building an extension

An extension is a small app that runs in a card on a board. It can be anything that fits in one page: a shared timer, a dice roller, a drawing game. Everyone on the board sees the same thing, live.

This is the full reference. The guide on the site is https://notepad.dog/docs/build-an-extension, from `apps/web/src/docs/content/build-an-extension.json`. When something here changes, change it there too.

You need this repo, Node 22 and `pnpm install` once. Run the commands from the DoggyNote folder; the extension itself can live anywhere.

## Start

1. Make one from the template. The folder's name becomes its id.

   ```bash
   pnpm extension:new ../my-timer
   ```
2. Run it.

   ```bash
   pnpm extension:dev ../my-timer
   ```
3. Open the address it prints. You're two people side by side, Rex and Fido, on a local board. Double-click the card to use it.
4. Change `index.js` and save. Both update within about a second and keep their saved values.

It runs the real server, app and sandbox on your computer, so what works here works on the site. Nothing leaves your computer, and each start begins empty.

To put it on the site, see [publishing-extensions.md](publishing-extensions.md). It takes one command.

## How it works

Your code draws in `<main id="app">` and talks to the board through `dn`.

```js
const button = document.createElement('button')
button.onclick = () => {
  const score = (dn.data.score ?? 0) + 1
  dn.set({ score }, `Score: ${score}`)
}
dn.on = () => { button.textContent = `Score: ${dn.data.score ?? 0}` }
document.getElementById('app').append(button)
```

| | |
|---|---|
| `dn.data` | The values saved on this card. |
| `dn.on = () => {}` | Your drawing function. Runs at the start and after every change, by anyone. |
| `dn.set({ name: value }, summary)` | Save values for everyone. `null` removes one. `summary` is the line shown when the card isn't running. |
| `dn.active` | True while this person is using the card. |
| `dn.broadcast(message)` | Tell everyone else who has the card open, now. Never saved. |
| `dn.onMessage = (message, from) => {}` | Messages from the others. `from` tells people apart, but isn't a name. |
| `dn.now()` | The time, the same for everyone. |
| `dn.me` | Who's using the card: `{ id, name }`, or `null`. [Needs allowing](#asking-for-more). |
| `dn.notify(key, time, text)` | Notify the people who chose that, at a time. [Needs allowing](#asking-for-more). |
| `dn.notifying` | True if this person chose it. |
| `dn.version` | Which of these this copy of DoggyNote has. 2 today: the three above came with 2. |

Your editor shows the same with completion, from `dn.d.ts`.

**Three things to know:**

- **Saving works only while someone is using the card.** That's from double-click until Escape or a click outside. A page that's only being watched can show changes, not make them.
- **Two people saving the same name at once: the last one wins.** Different names never clash. So give each person or item a name of its own (`vote_a1`), and keep things that belong together in one value.
- **A timer saves when it ends, not each second.** Save `{ endsAt: dn.now() + 60000 }` once, and have each screen work out what's left from `dn.now()`.

## Asking for more

Two things need an admin's OK. List them in `extension.json`:

```json
"permissions": ["name", "notify"]
```

The admin sees what you ask for when they approve the extension. If a later version asks for something new, it goes live without it until an admin chooses **Allow**. So always handle a "no". In the preview, everything you ask for is allowed.

**`name`: who's using the card.** `dn.me` is `{ id, name }` on that person's own screen, and `null` when you may not know. The name can change; the `id` doesn't. Save it only if the card needs it: everyone who can open the board can read what's saved.

**`notify`: notifications, even with DoggyNote closed.**

```js
const saved = await dn.notify('end', dn.now() + 60000, 'Time’s up')
```

- They reach only people who chose **Notify me** on that card: right-click it, or tap **More** on a phone. An extension can't choose for them. `dn.notifying` says whether this person did, so you can suggest it.
- The same key replaces the earlier one. `dn.notify('end', null)` cancels it.
- It works while the card is in use, like `dn.set`. `false` means it wasn't saved, such as offline, so say so on the card. `true` doesn't promise that anyone sees it.
- Everything is checked again as it's sent. Nothing goes out if the card or its board was buried, the person lost access, or the extension was turned off.
- The title is the extension's name. The text can be seen on a locked phone, so keep private things out of it.
- At most 20 waiting per card, up to 30 days ahead, 200 characters each.
- The Mac app can't show them. iPhones can once DoggyNote is on the Home Screen. "Notify me" is for people who can edit the board.

## Libraries and other files

`index.js` can import your own files, npm packages, TypeScript and JSX. Set `main` in `extension.json` if it starts somewhere else.

```js
import './style.css'           // adds the styles
import dog from './dog.png'    // an address for <img>; also .svg .jpg .webp .gif
import woof from './woof.mp3'  // new Audio(woof).play(); also .wav, .woff2 and .wasm
```

It all becomes one script of at most 1 MB.

**React:** run `npm init -y` and `npm install react react-dom` in your folder, set `main` to `index.jsx`, and redraw when `dn` changes:

```jsx
import { useEffect, useReducer } from 'react'
import { createRoot } from 'react-dom/client'

function App() {
  const [, redraw] = useReducer((n) => n + 1, 0)
  useEffect(() => { dn.on = redraw; redraw() }, [])
  const score = dn.data.score ?? 0
  return <button onClick={() => dn.set({ score: score + 1 })}>Score: {score}</button>
}
createRoot(document.getElementById('app')).render(<App />)
```

**Svelte, Vue, Solid, or your own build:** have it write one plain script, and set `main` to that file, such as `dist/index.js`. The preview updates whenever the file changes. Their versions that compile in the browser need `eval`, which is blocked.

## Looks

The theme's colours are CSS variables that follow light and dark: `--text`, `--textMuted`, `--panel`, `--card`, `--border`, `--accent`, `--accentText`, `--errorText` and [the rest](../packages/theme/src/tokens.ts).

The card's height comes from `extension.json` (60 to 800). People can make it wider or narrower, and use it on phones, so let things wrap and make buttons at least 44 pixels tall.

## What it can't do

The page is locked in, so that nobody has to read every version of your code before it goes live.

- **No network.** No `fetch`, and no images, fonts or scripts from other addresses. Import them instead.
- **No storage in the browser.** Use `dn.set`.
- **No frames, workers, `eval`, popups or `confirm()`.** Markup with an `<iframe>`, `<script>` or `srcdoc` in it is refused, and so are `document.write` and `DOMParser`.
- **It doesn't know who anyone is,** unless an admin allows it to see the name of whoever is using it.
- **32 KB and 64 values** saved per card. Live messages: 8 KB in 50 ms.
- **At most 8 run at once** on a screen. Others show their summary. While you use one, the others pause.

Don't put saved values or messages into `innerHTML`: use `textContent`. Someone else may have written them.

## When something goes wrong

- **It doesn't build:** the preview and the terminal say which file and line. The last version that worked keeps running.
- **It fails as it runs:** the card shows the first error to you, as its owner, and to admins. In the preview, both people see it, with the file and line. So does anything refused, such as a network request or a save that was too big.
- **To dig deeper:** open the browser's dev tools. In the preview they show your own files, unless a big library leaves no room. Then errors may not name your file and line either.
- **The port is taken:** add `--port 5210`.

How the sandbox works, and why: [extensions-prototype.md](extensions-prototype.md).
