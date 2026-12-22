// Prints a new key for push notifications: node scripts/vapid-key.mjs | pnpm exec wrangler secret put VAPID_KEY
const { privateKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])
const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', privateKey)
console.log(JSON.stringify({ kty, crv, x, y, d }))
