/**
 * What DoggyNote gives an extension. It's there before your code runs.
 *
 * - Read `dn.data`, and draw it in `dn.on`.
 * - Save with `dn.set`. Everyone with the board open sees it.
 * - Saving and sending work only while the person is using the card (`dn.active`).
 */
declare const dn: {
  /** Which features this copy of DoggyNote has. 2 today: `me`, `notifying` and `notify` came with 2. An installed Mac app can be behind the website. */
  readonly version: number
  /** The values saved on this card, by name. */
  readonly data: Record<string, any>
  /** True while this person is using the card: from double-click until Escape or a click outside. */
  readonly active: boolean
  /**
   * Your drawing function. Runs once at the start, then whenever `dn.data` or `dn.active` changes,
   * including your own `dn.set`. Don't call `dn.set` from here.
   */
  on: () => void
  /**
   * Save values. `null` or `undefined` removes one. Each name is saved on its own, so two people changing different names
   * both keep their change. For the same name the last one wins, so put things that belong together in one value.
   *
   * At most 64 values and 32 KB on a card. Names: letters, digits and _, 40 at most.
   *
   * @param summary One line shown when the card is too small to run, or the extension is off.
   * @example dn.set({ score: 3 }, 'Score: 3')
   */
  set(values: Record<string, unknown>, summary?: string): void
  /**
   * Tell everyone else who has the card open, right now. Never saved. Good for cursors and games.
   * At most 8 KB in 50 ms; more is dropped.
   */
  broadcast(message: unknown): void
  /** Runs for each message from someone else. `from` tells people apart, but isn't a name. */
  onMessage: (message: any, from: string) => void
  /**
   * Who's using this copy of the card, or null if you may not know. Needs `"permissions": ["name"]` in
   * extension.json, and an admin has to allow it. The name can change; the id doesn't.
   */
  readonly me: { id: string; name: string } | null
  /** True if this person chose "Notify me" on this card. Only they can: right-click the card, or More on a phone. */
  readonly notifying: boolean
  /**
   * Notify everyone who chose "Notify me" on this card, at a time, even with DoggyNote closed. The same key
   * replaces the earlier one, and no time cancels it. Needs `"permissions": ["notify"]`, allowed by an admin.
   *
   * At most 20 waiting on a card, up to 30 days ahead, 200 characters. The extension's name is the title.
   *
   * @returns false if it wasn't saved, such as offline. Say so on the card. True doesn't promise it's seen.
   * @example await dn.notify('end', dn.now() + 60000, 'Time’s up')
   */
  notify(key: string, at: number | null, text?: string): Promise<boolean>
  /** The time in milliseconds, the same for everyone even if their clock is wrong. Use it for timers. */
  now(): number
}

// `import './style.css'` adds the styles. Pictures, fonts and sounds become an address you can use.
declare module '*.css' {}
declare module '*.png' { const address: string; export default address }
declare module '*.jpg' { const address: string; export default address }
declare module '*.webp' { const address: string; export default address }
declare module '*.gif' { const address: string; export default address }
declare module '*.svg' { const address: string; export default address }
declare module '*.woff2' { const address: string; export default address }
declare module '*.mp3' { const address: string; export default address }
declare module '*.wav' { const address: string; export default address }
declare module '*.wasm' { const bytes: Uint8Array<ArrayBuffer>; export default bytes }
