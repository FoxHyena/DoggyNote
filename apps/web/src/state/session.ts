import type { PersonColor } from '@doggynote/core'
import { startProfiles, clearProfiles } from './profiles.ts'
import { createSignal } from 'solid-js'
import { ApiError, api, clearAssetToken, setBearer, setExpectedAccount } from './api.ts'
import * as doc from './doc.ts'
import * as idb from './idb.ts'
import { isTauri, tokenStore } from './platform.ts'

export type User = { id: string; username: string; displayName?: string | null; isAdmin: boolean; avatarId?: string | null; personColor?: PersonColor | null }

const USER_KEY = 'doggynote.user'
/** Survives sign-out and expired sessions, to identify the owner of caches created before account-scoped storage. */
const LAST_USER_KEY = 'doggynote.lastUserId'

export const [user, setUser] = createSignal<User | null>(null)

let previousOwner: string | null = null
try { previousOwner = localStorage.getItem(LAST_USER_KEY) ?? cachedUser()?.id ?? null } catch { /* Storage may be disabled. */ }

/** Bind local persistence before loading any board, including offline startup. */
export async function openAccountStorage() {
  const owner = user()!.id
  const legacyOwner = await idb.bindAccount(owner, previousOwner)
  doc.bindJournal(owner, legacyOwner)
  try { localStorage.setItem(LAST_USER_KEY, owner) } catch { /* IDB holds the owner. */ }
  previousOwner = owner
}

/** Browser tabs share a cookie. Finish the old account's local journal before
 * reloading a tab whose credentials were changed by another window. */
export function watchAccountChanges() {
  const changed = (event: StorageEvent) => {
    if (event.key === USER_KEY && user() && user()?.id !== cachedUser()?.id) location.reload()
  }
  window.addEventListener('storage', changed)
  return () => window.removeEventListener('storage', changed)
}

function cachedUser(): User | null {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) ?? 'null')
  } catch {
    return null
  }
}

function cacheUser(u: User | null) {
  try {
    if (u) localStorage.setItem(USER_KEY, JSON.stringify(u))
    else localStorage.removeItem(USER_KEY)
  } catch {
    // ignore
  }
}

/** Install acknowledged profile changes in memory and the offline identity cache. */
export function updateProfile(next: User) {
  if (user()?.id !== next.id) return
  setUser(next)
  cacheUser(next)
}

/**
 * 'ok': signed in. 'offline': server unreachable but this device was signed in,
 * so open the local copy. 'anon': show the login screen.
 */
export async function checkSession(): Promise<'ok' | 'offline' | 'anon'> {
  if (isTauri) setBearer(await tokenStore.get())
  try {
    const { user: u } = await api<{ user: User }>('/api/me', { account: null })
    setExpectedAccount(u.id)
    startProfiles(u.id)
    setUser(u)
    cacheUser(u)
    return 'ok'
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      clearProfiles()
      cacheUser(null)
      return 'anon'
    }
    const u = cachedUser()
    if (u) {
      setExpectedAccount(u.id)
      startProfiles(u.id)
      setUser(u)
      return 'offline'
    }
    return 'anon'
  }
}

export async function login(username: string, password: string): Promise<User> {
  if (user()) {
    const { endEdit } = await import('./ui.ts')
    endEdit()
    await doc.flush()
  }
  const res = await api<{ user: User; token?: string }>('/api/auth/login', { account: null, method: 'POST', json: { username, password, bearer: isTauri } })
  return acceptSession(res)
}

/** Install a login or signup session and isolate any previous account's local cache. */
export async function acceptSession(res: { user: User; token?: string }): Promise<User> {
  clearAssetToken()
  if (res.token) {
    await tokenStore.set(res.token)
    setBearer(res.token)
  }
  const changedAccount = !!user() && user()?.id !== res.user.id
  cacheUser(res.user)
  if (changedAccount) {
    location.reload()
    return new Promise<User>(() => {}) // The old editor cannot render the replacement account.
  }
  setExpectedAccount(res.user.id)
  startProfiles(res.user.id)
  setUser(res.user)
  return res.user
}

export class PendingLocalWork extends Error {}
export class UnconfirmedSignOut extends Error {}

export async function logout(keepCopy = false) {
  const owner = user()?.id
  if (!owner) return
  const [{ endEdit }, { syncNow }, { importingImages }, chats] = await Promise.all([
    import('./ui.ts'), import('./sync.ts'), import('./assets.ts'), import('./chats.ts'),
  ])
  endEdit()
  await doc.flush()
  if (importingImages()) throw new Error('Photos are still being added. Wait for the import to finish, then sign out.')
  const pending = async () => {
    const [edits, images] = await Promise.all([idb.keys('outbox'), idb.keys('meta', 'upload:')])
    return edits.length > 0 || images.length > 0
  }
  if (!keepCopy && await pending()) {
    await Promise.race([syncNow(), new Promise<void>(resolve => setTimeout(resolve, 3000))])
    await doc.flush()
  }
  const hasRecovery = (await idb.keys('meta', 'recovery:')).length > 0
  if (!keepCopy && (await pending() || hasRecovery)) {
    throw new PendingLocalWork('Some work is saved only on this device. Sign back in to this account to recover it.')
  }
  await chats.finishChatRunsBeforeLogout()
  try {
    await doc.flush()
  } catch (error) {
    await chats.resumeAfterFailedLogout()
    throw error
  }
  try {
    await api('/api/auth/logout', { method: 'POST', json: {}, signal: AbortSignal.timeout(5000) })
  } catch (error) {
    if (error instanceof ApiError && error.details.reason === 'account_changed') {
      location.reload()
      return
    }
    if (!(error instanceof ApiError && error.status === 401) && !isTauri) {
      await chats.resumeAfterFailedLogout()
      throw new UnconfirmedSignOut('Your work is still on this device. Check your connection and retry sign-out.')
    }
  }
  // Another window may have signed in while this server response was in flight.
  const current = cachedUser()
  if (current && current.id !== owner) { location.reload(); return }
  try { await tokenStore.clear() }
  catch {
    await chats.resumeAfterFailedLogout()
    throw new UnconfirmedSignOut('Your work is still on this device. DoggyNote could not clear its saved sign-in. Check Keychain access and retry sign-out.')
  }
  if (!keepCopy) await idb.clearSyncedAccount(owner).catch(() => {}) // An uncleared cache still belongs to its owner.
  setBearer(null)
  clearAssetToken()
  cacheUser(null)
  clearProfiles()
  location.hash = ''
  location.reload()
}
