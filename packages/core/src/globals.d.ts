// The few runtime globals core uses. They exist in browsers, Workers and Node,
// and declaring them here keeps the DOM lib (and DOM APIs) out of this package.
declare const crypto: { randomUUID(): string; getRandomValues(array: Uint8Array): Uint8Array }
declare class URL {
  constructor(url: string, base?: string)
  readonly href: string
  readonly protocol: string
  readonly port: string
  readonly username: string
  readonly password: string
  readonly hostname: string
  readonly pathname: string
}
declare function structuredClone<T>(v: T): T
declare function btoa(value: string): string
declare function atob(value: string): string
