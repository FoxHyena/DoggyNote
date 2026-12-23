/**
 * Extension cards (prototype, docs/extensions-prototype.md). Each value an extension saves is a field
 * of its own on the card, `ext_<name>`, so two people changing different values never overwrite each
 * other. `extSummary` is the line shown while its page isn't running.
 */
export const EXTENSION_FIELD = /^ext(?:Summary|_[a-zA-Z0-9_]{1,40})$/
export const isExtensionField = (key: string) => EXTENSION_FIELD.test(key)

/** What an extension may keep on one card. */
export const EXTENSION_CAPS = { values: 64, bytes: 32 * 1024, summary: 200 } as const
/** What the server refuses beyond (twice that, so two people saving at once never trip on the edge). */
export const EXTENSION_SERVER_CAPS = { values: 128, bytes: 64 * 1024 } as const
/** The largest live-message frame, and how many a second one connection may send. */
export const EXTENSION_FRAME = { bytes: 8 * 1024, perSecond: 30 } as const

/** The values an extension has saved, by its own names. */
export function extensionData(card: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(card).filter(([k, v]) => k.startsWith('ext_') && isExtensionField(k) && v != null).map(([k, v]) => [k.slice(4), v]))
}

export function extensionTooBig(card: object, caps: { values: number; bytes: number }): boolean {
  const data = extensionData(card)
  return Object.keys(data).length > caps.values || JSON.stringify(data).length > caps.bytes
}

/** What an extension can ask for in extension.json. Each does nothing until an admin allows it. */
export const EXTENSION_PERMISSIONS = ['name', 'notify'] as const
export type ExtensionPermission = (typeof EXTENSION_PERMISSIONS)[number]
/** Null for anything that isn't a list of them. Always in the same order, so two lists can be compared. */
export function extensionPermissions(value: unknown): ExtensionPermission[] | null {
  if (!Array.isArray(value) || !value.every((v) => (EXTENSION_PERMISSIONS as readonly unknown[]).includes(v))) return null
  return EXTENSION_PERMISSIONS.filter((p) => value.includes(p))
}
/** Notifications one card may have waiting, how far ahead, and how long the text may be. */
export const EXTENSION_ALARMS = { waiting: 20, days: 30, text: 200 } as const
export const ALARM_KEY = /^[a-zA-Z0-9_]{1,40}$/

/** What `dn` can do (packages/extension-kit/dn.d.ts). Raise it with each addition, so an extension can check `dn.version`. */
export const EXTENSION_BRIDGE = 2
