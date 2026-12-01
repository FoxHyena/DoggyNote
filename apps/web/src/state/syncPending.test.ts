import { afterEach, expect, it, vi } from 'vitest'
import { syncPendingChanges } from './syncPending.ts'
import { outboxSize } from './doc.ts'
import { syncNow } from './sync.ts'

vi.mock('./sync.ts', () => ({ syncNow: vi.fn(async () => {}) }))
vi.mock('./doc.ts', () => ({ outboxSize: vi.fn() }))

afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals() })

it('drains a measurement queued during the last pull before a proposal decision', async () => {
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => callback(0))
  vi.mocked(outboxSize).mockReturnValueOnce(1).mockReturnValue(0)
  await syncPendingChanges()
  expect(syncNow).toHaveBeenCalledTimes(2)
})

it('keeps the decision blocked when local work still cannot sync', async () => {
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => callback(0))
  vi.mocked(outboxSize).mockReturnValue(1)
  await expect(syncPendingChanges()).rejects.toThrow('waiting to sync')
  expect(syncNow).toHaveBeenCalledTimes(4)
})
