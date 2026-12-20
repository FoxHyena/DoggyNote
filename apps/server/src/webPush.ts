// Web Push with WebCrypto only: message encryption (RFC 8291) and the server's signature (RFC 8292).
import { b64url, fromB64url } from './crypto.ts'

export type PushDevice = { endpoint: string; p256dh: string; auth: string }

const enc = new TextEncoder()
const DAY = 86_400
const CURVE = { name: 'ECDH', namedCurve: 'P-256' }
const concat = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

async function hkdf(salt: Uint8Array<ArrayBuffer>, secret: Uint8Array<ArrayBuffer>, info: Uint8Array, length: number) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8))
}

/** Only the device can read the result; the push service in between can't. `sender` and `salt` are fixed only by the RFC's test. */
export async function encryptPush(text: string, device: Pick<PushDevice, 'p256dh' | 'auth'>, sender?: CryptoKeyPair, salt: Uint8Array<ArrayBuffer> = crypto.getRandomValues(new Uint8Array(16))) {
  const pair = sender ?? await crypto.subtle.generateKey(CURVE, true, ['deriveBits']) as CryptoKeyPair
  const theirs = fromB64url(device.p256dh)
  const ours = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer)
  const peer = await crypto.subtle.importKey('raw', theirs, CURVE, false, [])
  // workers-types spells this field `$public`; the runtime and Node take the standard `public`.
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: peer } as unknown as SubtleCryptoDeriveKeyAlgorithm, pair.privateKey, 256))
  const secret = await hkdf(fromB64url(device.auth), shared, concat(enc.encode('WebPush: info\0'), theirs, ours), 32)
  const key = await crypto.subtle.importKey('raw', await hkdf(salt, secret, enc.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt'])
  const nonce = await hkdf(salt, secret, enc.encode('Content-Encoding: nonce\0'), 12)
  // One record; 2 marks it as the last.
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(enc.encode(text), new Uint8Array([2]))))
  return concat(salt, new Uint8Array([0, 0, 16, 0, ours.length]), ours, body)
}

/** The public half of VAPID_KEY, as browsers want it, or null while push isn't set up. */
export function vapidPublicKey(jwk: string | undefined): string | null {
  if (!jwk) return null
  const { x, y } = JSON.parse(jwk) as { x: string; y: string }
  return b64url(concat(new Uint8Array([4]), fromB64url(x), fromB64url(y)))
}

async function vapidHeader(jwk: string, endpoint: string, subject: string) {
  const { kty, crv, x, y, d } = JSON.parse(jwk) as JsonWebKey
  const key = await crypto.subtle.importKey('jwk', { kty, crv, x, y, d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const part = (value: unknown) => b64url(enc.encode(JSON.stringify(value)))
  const claims = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + DAY / 2, sub: subject })}`
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(claims)))
  return `vapid t=${claims}.${b64url(signature)}, k=${vapidPublicKey(jwk)}`
}

/** The push service's answer: 2xx accepted, 404 or 410 the device is gone, 0 unreachable. */
export async function sendPush(device: PushDevice, message: unknown, jwk: string, subject: string): Promise<number> {
  try {
    const response = await fetch(device.endpoint, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
      headers: { authorization: await vapidHeader(jwk, device.endpoint, subject), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: String(DAY), urgency: 'high' },
      body: await encryptPush(JSON.stringify(message), device),
    })
    await response.body?.cancel()
    return response.status
  } catch { return 0 }
}
