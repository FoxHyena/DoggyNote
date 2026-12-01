// HTTP client for the Worker. The browser build talks to its own origin with a
// session cookie. The desktop build talks to the deployed server with a bearer
// token (cookies don't cross from tauri:// to https://).

export const API_BASE: string = (import.meta.env.VITE_API_BASE as string | undefined) ?? ''

/** The public guides. The desktop app opens them on the site, in the browser. */
export const GUIDES_URL = `${API_BASE}/docs`

let expectedAccount: string | null = null
export const setExpectedAccount = (owner: string | null) => { expectedAccount = owner }

let bearer: string | null = null
export const setBearer = (t: string | null) => (bearer = t)
export const hasBearer = () => !!bearer

export class ApiError extends Error {
  status: number
  details: Record<string, unknown>
  constructor(status: number, message: string, details: Record<string, unknown> = {}) {
    super(message)
    this.status = status
    this.details = details
  }
}

/** Plain words for a failure the server didn't explain. "Bad Gateway" means nothing to anyone. */
export function statusMessage(status: number): string {
  if (status === 401) return 'Signed out. Sign in again to carry on.'
  if (status === 403) return "You don't have access to that."
  if (status === 404) return "That couldn't be found. It may have moved."
  if (status === 413) return 'That is too big to send.'
  if (status === 429) return 'Too many tries at once. Wait a moment, then try again.'
  if (status >= 500) return "The server isn't answering properly right now."
  return `Something went wrong (code ${status}). Try again.`
}

type ApiInit = RequestInit & { json?: unknown; account?: string | null }

/** Pin authenticated requests to the originating account even if another tab
 * replaces the shared cookie before this request reaches the Worker. */
export async function apiRaw(path: string, init: ApiInit = {}): Promise<Response> {
  const { json, account = expectedAccount, ...options } = init
  const headers = new Headers(options.headers)
  if (account) headers.set('x-doggynote-account', account)
  headers.set('x-doggynote-protocol', '4')
  if (bearer) headers.set('authorization', `Bearer ${bearer}`)
  let body = options.body
  if (json !== undefined) {
    headers.set('content-type', 'application/json')
    body = JSON.stringify(json)
  }
  const res = await fetch(API_BASE + path, {
    ...options,
    headers,
    body,
    // Cookies only same-origin (the browser app). The desktop app is cross-origin and uses a bearer token.
    credentials: API_BASE ? 'omit' : 'same-origin',
  })
  if (!res.ok) {
    let msg = statusMessage(res.status)
    let details: Record<string, unknown> = {}
    try {
      details = await res.json() as Record<string, unknown>
      msg = typeof details.error === 'string' ? details.error : msg
    } catch {
      // not JSON
    }
    throw new ApiError(res.status, msg, details)
  }
  return res
}

export async function api<T>(path: string, init: ApiInit = {}): Promise<T> {
  const res = await apiRaw(path, init)
  const type = res.headers.get('content-type') ?? ''
  return (type.includes('application/json') ? res.json() : res.text()) as Promise<T>
}

// ---- image URLs ------------------------------------------------------------
// Images need a credential. The browser editor's <img> sends the session cookie
// on its own. The desktop app's <img> is cross-origin and can't send a bearer
// header, so it appends a daily asset token. The share viewer appends its share
// token, which only unlocks images on the boards that link covers.

let shareToken: string | null = null
export const setShareToken = (t: string | null) => (shareToken = t)
/** True in the share viewer, which has no session for signed-in-only endpoints. */
export const isShareViewer = () => !!shareToken

let assetToken: { token: string; expiresAt: number } | null = null
let assetTokenReq: Promise<string | null> | null = null

async function currentAssetToken(): Promise<string | null> {
  if (assetToken && assetToken.expiresAt - Date.now() > 3_600_000) return assetToken.token
  assetTokenReq ??= api<{ token: string; expiresAt: number }>('/api/assets/token')
    .then((t) => {
      assetToken = t
      return t.token
    })
    .catch(() => assetToken?.token ?? null)
    .finally(() => (assetTokenReq = null))
  return assetTokenReq
}

export const clearAssetToken = () => (assetToken = null)

/** Server URL for an image, with whatever credential this client needs. */
export async function assetUrl(assetId: string, size: string): Promise<string> {
  const base = `${API_BASE}/api/assets/${encodeURIComponent(assetId)}/${size}`
  if (shareToken) return `${base}?share=${encodeURIComponent(shareToken)}`
  if (bearer) {
    const t = await currentAssetToken()
    return t ? `${base}?t=${encodeURIComponent(t)}` : base
  }
  return base
}

/** Download URL for an uploaded file, with whatever credential this client needs. */
export async function fileUrl(assetId: string): Promise<string> {
  const base = `${API_BASE}/api/files/${encodeURIComponent(assetId)}`
  if (shareToken) return `${base}?share=${encodeURIComponent(shareToken)}`
  if (bearer) {
    const t = await currentAssetToken()
    return t ? `${base}?t=${encodeURIComponent(t)}` : base
  }
  return base
}

/** Profile photos are signed-in only; a share token never authorizes them. */
export async function avatarUrl(userId: string, avatarId: string): Promise<string | undefined> {
  if (shareToken) return undefined
  const base = `${API_BASE}/api/avatars/${encodeURIComponent(userId)}/${encodeURIComponent(avatarId)}`
  if (!bearer) return base
  const token = await currentAssetToken()
  return token ? `${base}?t=${encodeURIComponent(token)}` : undefined
}
