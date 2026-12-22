import type { PersonColor } from '@doggynote/core'
export type Env = {
  TELEGRAM_BOT_TOKEN?: string
  TELEGRAM_BOT_USERNAME?: string
  TELEGRAM_WEBHOOK_SECRET?: string
  DB: D1Database
  ROOMS: DurableObjectNamespace
  NOTIFIER: DurableObjectNamespace
  BUCKET: R2Bucket
  ASSETS?: Fetcher
  ALLOWED_ORIGINS?: string
  DEV_DIAG?: string
  /** Where published extensions run (extensionHost.ts), without a trailing slash. Unset: extensions are off. */
  EXTENSIONS_URL?: string
  /** HMAC key for image URL tokens (wrangler secret put ASSET_TOKEN_SECRET). */
  ASSET_TOKEN_SECRET?: string
  /** Set by CI on deploy (wrangler deploy --var APP_VERSION:x.y.z). */
  APP_VERSION?: string
  /** Oldest desktop version the API still supports; older apps must update. */
  MIN_CLIENT?: string
  /** Private key for push notifications (scripts/vapid-key.mjs). Unset: the app doesn't offer them. */
  VAPID_KEY?: string
  /** TMDB API Read Access Token for movie cards (wrangler secret put TMDB_TOKEN). Unset: movie search says it isn't set up. */
  TMDB_TOKEN?: string
  /** Enable after confirming data reuse with the upstream sources. */
  CONS_FYI_CATALOG?: string
  /** Local fixture origin for browser tests. */
  CONS_FYI_BASE?: string
  /** Tests only: a stand-in for https://api.themoviedb.org/3 and https://image.tmdb.org/t/p. */
  TMDB_BASE?: string
  TMDB_IMAGE_BASE?: string
}

export type User = { id: string; username: string; displayName?: string | null; isAdmin: boolean; avatarId?: string | null; personColor?: PersonColor | null }

export type AppEnv = { Bindings: Env; Variables: { user: User; sessionHash: string; clipperId?: string } }
