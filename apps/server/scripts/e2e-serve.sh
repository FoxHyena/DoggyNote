#!/bin/sh
# wrangler dev on a fresh local D1 + R2 with test users (see e2e-seed.mjs).
# PORT picks the port (default 8787; the e2e suite uses its own). DESKTOP_PORT is the
# origin the desktop-flavour test build is served from. FIXTURE_PORT is the fake TMDB
# (web/e2e/fixture-server.mjs). E2E_SEEDED=1 serves E2E_PERSIST_DIR as it is.
set -e
cd "$(dirname "$0")/.."
DIR=${E2E_PERSIST_DIR:-.wrangler/e2e}
[ -n "$E2E_SEEDED" ] || node --experimental-strip-types --no-warnings scripts/e2e-seed.mjs "$DIR"
: > "$DIR/fixture.env"
# Tests do not use the inspector. An ephemeral port avoids a race with another
# worktree's Worker even when their HTTP ports already differ.
exec pnpm exec wrangler dev --env-file "$DIR/fixture.env" --port "${PORT:-8787}" --inspector-port 0 --persist-to "$DIR" --var ALLOWED_ORIGINS:tauri://localhost,http://localhost:${DESKTOP_PORT:-4174} --var DEV_DIAG:1 --var MIN_CLIENT:0.0.0 --var ASSET_TOKEN_SECRET:e2e-only-not-a-real-secret \
  --var CONS_FYI_CATALOG:enabled --var CONS_FYI_BASE:http://localhost:${FIXTURE_PORT:-5180}/conventions --var TMDB_TOKEN:e2e-tmdb-token --var TMDB_BASE:http://localhost:${FIXTURE_PORT:-5180}/tmdb/3 --var TMDB_IMAGE_BASE:http://localhost:${FIXTURE_PORT:-5180}/tmdb-img \
  --var "VAPID_KEY:$(node scripts/vapid-key.mjs)" \
  --var TELEGRAM_BOT_TOKEN:fixture-only-never-sent --var TELEGRAM_BOT_USERNAME:DoggyNoteFixtureBot --var TELEGRAM_WEBHOOK_SECRET:e2e-sticker-webhook
