import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, type Page } from '@playwright/test'

/** A stand-in for Apple's, Google's or Mozilla's push service, and for the phone that can read what it's sent. */
export async function pushService() {
  const device = createECDH('prime256v1'), auth = randomBytes(16), received: { headers: IncomingHttpHeaders; body: Buffer }[] = []
  device.generateKeys()
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c)).on('end', () => { received.push({ headers: req.headers, body: Buffer.concat(chunks) }); res.writeHead(201).end() })
  })
  // On every address: `localhost` can mean IPv4 here and IPv6 to the Worker.
  await new Promise<void>((done) => server.listen(0, done))
  const origin = `http://localhost:${(server.address() as AddressInfo).port}`
  return {
    received,
    subscription: { endpoint: `${origin}/${crypto.randomUUID()}`, keys: { p256dh: device.getPublicKey('base64url'), auth: auth.toString('base64url') } },
    close: () => server.close(),
    /** Check the server's signature the way a push service does, then decrypt the way a browser does. */
    read({ headers, body }: { headers: IncomingHttpHeaders; body: Buffer }, serverKey: string) {
      const [, token, key] = headers.authorization!.match(/^vapid t=([^,]+), k=(.+)$/)!
      expect(key).toBe(serverKey)
      const point = Buffer.from(key, 'base64url'), [head, claims, signature] = token.split('.')
      const publicKey = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } })
      expect(verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))).toBe(true)
      expect(JSON.parse(Buffer.from(claims, 'base64url').toString()).aud).toBe(origin)
      const salt = body.subarray(0, 16), sender = body.subarray(21, 86), sealed = body.subarray(86)
      const secret = Buffer.from(hkdfSync('sha256', device.computeSecret(sender), auth, Buffer.concat([Buffer.from('WebPush: info\0'), device.getPublicKey(), sender]), 32))
      const open = createDecipheriv('aes-128-gcm', Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: aes128gcm\0', 16)), Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: nonce\0', 12)))
      open.setAuthTag(sealed.subarray(-16))
      const plain = Buffer.concat([open.update(sealed.subarray(0, -16)), open.final()])
      return JSON.parse(plain.subarray(0, -1).toString()) as { tag: string; title: string; body: string; board: string | null }
    },
  }
}

/** Test browsers can't reach a real push service, so hand the page a subscription of ours. */
export const fakePush = (page: Page, subscription: object, permission = 'granted') => page.addInitScript(({ subscription, permission }) => {
  const KEY = 'test.subscribed'
  const made = () => ({ ...subscription, options: {}, toJSON: () => subscription, unsubscribe: async () => { localStorage.removeItem(KEY); return true } })
  const pushManager = { getSubscription: async () => (localStorage.getItem(KEY) ? made() : null), subscribe: async () => { localStorage.setItem(KEY, '1'); return made() } }
  const worker = Object.assign(new EventTarget(), { register: async () => ({ pushManager }), ready: Promise.resolve({ pushManager }) })
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker })
  Object.assign(window, { PushManager: class {}, Notification: class { static permission = permission; static requestPermission = async () => permission } })
}, { subscription, permission })

export async function pushFlow(page: Page, service: Awaited<ReturnType<typeof pushService>>, press: (testid: string) => Promise<void>) {
  const toggle = page.getByTestId('push-toggle')
  await press('account')
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await expect(page.getByTestId('push-test')).toHaveCount(0)
  await press('push-toggle')
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await press('push-test')
  await expect.poll(() => service.received.length, { timeout: 20_000 }).toBe(1)
  const { key } = await (await page.request.get('/api/push/key')).json() as { key: string }
  const message = service.read(service.received[0], key)
  expect(message).toMatchObject({ title: 'DoggyNote', body: 'Woof! Notifications work on this device.', board: null })
  return message
}
