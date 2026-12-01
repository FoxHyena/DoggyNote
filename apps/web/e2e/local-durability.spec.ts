import { expect, test, type Page } from '@playwright/test'
import { addNote, cardByText, freshBoard, postSync, pullAllObjects, waitForSync } from './helpers.ts'

async function png(page: Page, color = "black") {
  const data = await page.evaluate(fill => {
    const canvas = document.createElement('canvas')
    canvas.width = 24; canvas.height = 16
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = fill; ctx.fillRect(0, 0, 24, 16)
    return canvas.toDataURL('image/png').split(',')[1]!
  }, color)
  return Buffer.from(data, 'base64')
}

test('a failed image stays queued while an unrelated note reaches the server', async ({ page }) => {
  await freshBoard(page)
  await waitForSync(page)
  const board = new URL(page.url()).hash.split('/').pop()
  let release!: () => void
  const barrier = new Promise<void>(resolve => { release = resolve })
  let uploading = false
  await page.route('**/api/assets/*/*', async route => {
    if (route.request().method() !== 'PUT') return route.continue()
    uploading = true
    await barrier
    await route.fulfill({ status: 503 }).catch(() => {})
  })
  await page.getByTestId('image-input').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: await png(page) })
  await expect.poll(() => uploading).toBe(true)
  const note = 'A note independent of a queued image'
  await addNote(page, note, 0.24, 0.72)
  const onBoard = async () => (await pullAllObjects(page.request)).objects.filter(o => o.boardId === board)
  await expect.poll(async () => (await onBoard()).some(o => o.content?.md === note)).toBe(true)
  expect((await onBoard()).filter(o => o.type === 'image')).toHaveLength(0)
  release()
  await expect(page.getByTestId('sync-status')).toHaveAttribute('data-sync-state', 'error')
  await page.unroute('**/api/assets/*/*')
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await waitForSync(page)
  expect((await onBoard()).filter(o => o.type === 'image')).toHaveLength(1)
})

test('a delayed image stays on the original board and a bad file is reported', async ({ page }) => {
  await freshBoard(page, 'Second destination')
  const second = new URL(page.url()).hash
  await freshBoard(page, 'First destination')
  const first = new URL(page.url()).hash.split('/').pop()
  const image = await png(page)
  await page.evaluate(() => {
    const decode = window.createImageBitmap.bind(window)
    const barrier = new Promise<void>(resolve => window.addEventListener('resume-decode', () => resolve(), { once: true }))
    window.createImageBitmap = (async (file: Blob) => {
      document.body.dataset.decoding = 'true'
      await barrier
      return decode(file)
    }) as typeof createImageBitmap
  })
  await page.getByTestId('image-input').setInputFiles([
    { name: 'valid.png', mimeType: 'image/png', buffer: image },
    { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('broken') },
  ])
  await expect(page.locator('body')).toHaveAttribute('data-decoding', 'true')
  await page.evaluate(hash => { location.hash = hash }, second)
  await expect(page.getByTestId('board-name')).toHaveText('Second destination')
  await page.evaluate(() => window.dispatchEvent(new Event('resume-decode')))
  await expect(page.getByText(/Added 1 of 2 images.*broken.png/)).toBeVisible()
  await waitForSync(page)
  const { objects } = await pullAllObjects(page.request)
  expect(objects.filter(o => o.type === 'image' && o.boardId === first)).toHaveLength(1)
  await expect(page.getByTestId('card-image')).toHaveCount(0)
})

test('quick capture keeps failed images and its text draft when another image is pasted', async ({ page }) => {
  await page.goto('/#/capture')
  const input = page.getByTestId('capture-input')
  await input.fill('A separate thought')
  const buffer = (await png(page)).toString('base64')
  const uploads = new Map<string, number>()
  let fail = true
  await page.route('**/api/assets/*/*', route => {
    const id = new URL(route.request().url()).pathname.split('/')[3]!
    uploads.set(id, (uploads.get(id) ?? 0) + 1)
    return fail && uploads.size === 2 ? route.fulfill({ status: 503 }) : route.continue()
  })
  const paste = (names: string[]) => input.evaluate((el, { encoded, names }) => {
    const dt = new DataTransfer()
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0))
    for (const name of names) dt.items.add(new File([bytes], name, { type: 'image/png' }))
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: dt })
    el.dispatchEvent(event)
  }, { encoded: buffer, names })
  await paste(['first.png', 'second.png'])
  await expect(page.getByTestId('capture-status')).toContainText('Could not save second.png')
  await expect(input).toBeEnabled()
  await page.getByRole('button', { name: 'Retry images' }).click()
  await expect.poll(() => [...uploads.values()]).toEqual([4, 2])
  await expect(input).toBeEnabled()
  fail = false
  await paste(['third.png'])
  await expect(page.getByTestId('capture-status')).toContainText('Saved')
  await expect(input).toHaveValue('A separate thought')
  expect([...uploads.values()]).toEqual([4, 6, 4])
  const { objects } = await pullAllObjects(page.request)
  const savedAssets = objects.filter(o => o.type === 'image' && uploads.has(o.content?.assetId)).map(o => o.content.assetId)
  expect(savedAssets.sort()).toEqual([...uploads.keys()].sort())
})

test('quick capture retries a committed text draft without duplicating its Inbox card', async ({ page }) => {
  await page.goto('/#/capture')
  const input = page.getByTestId('capture-input')
  const draft = 'A capture with a lost response ' + crypto.randomUUID()
  await input.fill(draft)
  const ids: string[] = []
  await page.route('**/api/inbox/capture', async route => {
    const changes = route.request().postDataJSON().changes as { id: string; patch: { kind: string } }[]
    ids.push(changes.find(change => change.patch.kind === 'card')!.id)
    if (ids.length === 1) {
      // Two overlapping deliveries can both reach the Worker before the client sees a response.
      const committed = await Promise.all([route.fetch(), route.fetch()])
      expect(committed.map(r => r.status())).toEqual([200, 200])
      return route.abort('connectionreset')
    }
    return route.continue()
  })
  await input.press('Enter')
  await expect(page.getByTestId('capture-status')).toHaveAttribute('data-state', 'error')
  await expect(input).toHaveValue(draft)
  await page.getByTestId('capture-save').click()
  await expect(page.getByTestId('capture-status')).toHaveAttribute('data-state', 'saved')
  expect(ids).toEqual([ids[0], ids[0]])
  const { objects } = await pullAllObjects(page.request)
  expect(objects.filter(o => o.content?.md === draft).map(o => o.id)).toEqual([ids[0]])
})

test('the editor retries when local storage becomes available', async ({ page }) => {
  await freshBoard(page, 'Recover local storage')
  await waitForSync(page)
  await page.addInitScript(() => {
    const open = indexedDB.open.bind(indexedDB)
    indexedDB.open = () => { throw new DOMException('Storage blocked', 'SecurityError') }
    window.addEventListener('allow-storage', () => { indexedDB.open = open })
  })
  await page.reload()
  await expect(page.getByRole('alert')).toContainText('Local storage is unavailable')
  await page.evaluate(() => window.dispatchEvent(new Event('allow-storage')))
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByTestId('board-name')).toHaveText('Recover local storage')
})

test('a fresh root opens the personal board when Web Storage is denied and IndexedDB is available', async ({ page }) => {
  const access = await page.request.get('/api/access')
  expect(access.ok()).toBe(true)
  const { homeBoardId } = await access.json()
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() { throw new DOMException('Storage blocked', 'SecurityError') },
    })
  })
  await page.goto('/')
  await expect(page.getByTestId('canvas')).toBeVisible()
  await expect.poll(() => decodeURIComponent(new URL(page.url()).hash)).toBe(`#/b/${homeBoardId}`)
})

test('an unacknowledged sign-out can be retried after its session was revoked', async ({ page }) => {
  expect((await page.request.post('/api/auth/login', { data: { username: 'rex', password: 'goodboy123' } })).ok()).toBe(true)
  await page.goto('/')
  await waitForSync(page)
  await page.route('**/api/auth/logout', async route => {
    expect((await route.fetch()).ok()).toBe(true)
    await route.abort('connectionreset')
  }, { times: 1 })
  await page.getByTestId('account').click()
  await page.getByTestId('sign-out').click()
  const dialog = page.getByTestId('sign-out-dialog')
  await expect(dialog.getByRole('heading')).toHaveText('Couldn’t confirm sign-out')
  await expect(dialog.getByRole('button', { name: 'Back to board' })).toBeFocused()
  expect((await page.request.get('/api/me')).status()).toBe(401)
  await dialog.getByRole('button', { name: 'Retry sign-out' }).click()
  await expect(page.getByTestId('login-form')).toBeVisible()
})

test('sign-out can retain pending work for its owner across another account’s login', async ({ page }) => {
  // Mint a private cookie so this sign-out cannot revoke another worker's test session.
  expect((await page.request.post('/api/auth/login', { data: { username: 'rex', password: 'goodboy123' } })).ok()).toBe(true)
  await freshBoard(page)
  await waitForSync(page)
  const url = page.url()
  let resume!: () => void
  const stalled = new Promise<void>(resolve => { resume = resolve })
  await page.route('**/api/sync', async route => {
    await stalled
    await route.abort().catch(() => {})
  })
  const text = 'Local recovery ' + crypto.randomUUID()
  await addNote(page, text, 0.2, 0.7)
  const signOut = async () => {
    await page.getByTestId('account').click()
    await page.getByTestId('sign-out').click()
  }
  const signIn = async (username: string, password: string) => {
    const form = page.getByTestId('login-form')
    await form.getByLabel('Username').fill(username)
    await form.getByLabel('Password').fill(password)
    await form.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByTestId('canvas')).toBeVisible()
  }
  await signOut()
  await page.getByRole('button', { name: 'Stay signed in' }).click({ timeout: 10_000 })
  await expect(cardByText(page, text)).toBeVisible()
  await signOut()
  await page.getByRole('button', { name: 'Keep a local copy and sign out' }).click()
  await expect(page.getByTestId('login-form')).toBeVisible()
  resume()
  await page.unroute('**/api/sync')
  await signIn('fido', 'fetchfetch')
  await waitForSync(page)
  expect((await pullAllObjects(page.request)).objects.some(o => o.content?.md === text)).toBe(false)
  await signOut()
  await signIn('rex', 'goodboy123')
  await page.goto(url)
  await expect(cardByText(page, text)).toBeVisible()
  await waitForSync(page)
  expect((await pullAllObjects(page.request)).objects.some(o => o.content?.md === text)).toBe(true)
})

test('an unidentified legacy recovery cache stays isolated even when its objects store is empty', async ({ page }) => {
  await page.route('**/durability-seed', route => route.fulfill({ contentType: 'text/html', body: '<title>Storage fixture</title>' }))
  await page.goto('/durability-seed')
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    localStorage.clear()
    const request = indexedDB.open('doggynote', 1)
    request.onupgradeneeded = () => {
      for (const store of ['objects', 'outbox', 'assets', 'meta']) request.result.createObjectStore(store)
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('meta', 'readwrite')
      tx.objectStore('meta').put({ id: 'private', patch: {}, reason: 'Other user', savedAt: 1 }, 'recovery:private')
      tx.oncomplete = () => { db.close(); resolve() }
      tx.onerror = () => reject(tx.error)
    }
  }))
  await page.goto('/')
  await expect(page.getByTestId('canvas')).toBeVisible()
  await waitForSync(page)
  await page.getByTestId('sync-status').click()
  await expect(page.getByTestId('download-recovery')).toHaveCount(0)
  const legacyKeys = await page.evaluate(() => new Promise<IDBValidKey[]>((resolve, reject) => {
    const request = indexedDB.open('doggynote')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const keys = request.result.transaction('meta').objectStore('meta').getAllKeys()
      keys.onsuccess = () => { request.result.close(); resolve(keys.result) }
    }
  }))
  expect(legacyKeys).toContain('recovery:private')
})

test('a partial local image can be repaired without changing its card or asset ID', async ({ page }) => {
  await freshBoard(page)
  await waitForSync(page)
  const malformed = `0000-${crypto.randomUUID()}`
  const boardId = page.url().split('/').pop()!
  const unrelated = { id: malformed, boardId, kind: 'card', type: 'image', content: null, x: 600, y: 100, w: 100, h: 100, createdAt: 1 }
  expect((await postSync(page.request, { data: { changes: [{ id: malformed, patch: unrelated }] } })).ok()).toBe(true)
  await page.reload()
  await waitForSync(page)
  await page.route('**/api/assets/*/*', route => route.request().method() === 'PUT' ? route.fulfill({ status: 503 }) : route.continue())
  const file = { name: 'original.png', mimeType: 'image/png', buffer: await png(page) }
  await page.getByTestId('image-input').setInputFiles(file)
  await expect(page.getByTestId('sync-status')).toHaveAttribute('data-sync-state', 'error')
  const card = await page.locator(`[data-testid="card"]:not([data-card-id="${malformed}"])`).getAttribute('data-card-id')
  const asset = await page.evaluate(() => new Promise<string>((resolve, reject) => {
    const request = indexedDB.open('doggynote')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result, tx = db.transaction(['meta', 'assets'], 'readwrite')
      let id: string
      const keys = tx.objectStore('meta').getAllKeys()
      keys.onsuccess = () => {
        id = String(keys.result.find(key => String(key).startsWith('upload:'))).slice(7)
        tx.objectStore('assets').delete(id + '/full')
      }
      tx.oncomplete = () => { db.close(); resolve(id) }
      tx.onerror = () => reject(tx.error)
    }
  }))
  await page.unroute('**/api/assets/*/*')
  await page.getByTestId('sync-status').click()
  await expect(page.getByRole('button', { name: 'Choose original image' })).toBeVisible()
  await page.getByTestId('repair-image-input').setInputFiles({ ...file, buffer: await png(page, 'red') })
  await expect(page.getByRole('alert').filter({ hasText: 'differs from the saved preview' })).toBeVisible()
  await page.getByTestId('repair-image-input').setInputFiles(file)
  await waitForSync(page)
  const { objects } = await pullAllObjects(page.request)
  expect(objects.find(o => o.id === card)?.content.assetId).toBe(asset)
})
