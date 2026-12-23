import { api } from './api.ts'
import { alarms, extensionCan, kit, loadPublished } from './extensionFrames.ts'
import { pushState, turnOnPush } from './push.ts'
import { showToast } from './toast.ts'

// Notifications from an extension card (docs/building-extensions.md). The extension saves a time;
// each person decides for themselves whether that card may notify them.

const path = (card: string, what: string) => `/api/extension-cards/${encodeURIComponent(card)}/${what}`

/** Returns what went wrong, for whoever looks after the extension, or nothing. */
export async function setNotification(card: string, extension: string, key: unknown, at: unknown, text: unknown): Promise<string | undefined> {
  if (!extensionCan(extension, 'notify')) return 'dn.notify did nothing: add "notify" to permissions in extension.json, and an admin has to allow it.'
  const now = performance.now()
  if (alarms.wait(now)) return 'dn.notify was called too often.'
  alarms.spend(now)
  try { await api(path(card, 'notify'), { method: 'POST', json: { key, at, text } }) }
  catch (e) { return `dn.notify wasn’t saved. ${e instanceof Error ? e.message : ''}`.trim() }
}

/** "Notify me". Call straight from a tap: browsers only ask for permission then. */
export async function follow(card: string, on: boolean) {
  try {
    // In the developer preview there's no one to ask: the board is in a frame, and nothing leaves the computer.
    if (on && !kit && pushState() === 'off') await turnOnPush()
    await api(path(card, 'follow'), { method: 'POST', json: { on } })
    await loadPublished()
    showToast(!on ? 'This card won’t notify you any more.' : pushState() === 'on' || kit ? 'This card will notify you.' : 'This card will notify you on devices where you’ve turned on notifications. This one can’t show them.')
  } catch (e) { showToast(e instanceof Error ? e.message : 'Couldn’t change notifications. Try again later.') }
}
