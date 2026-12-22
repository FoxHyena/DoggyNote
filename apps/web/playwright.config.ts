import { defineConfig, devices } from '@playwright/test'
import { FIXTURES, WEB_PORT, authFile } from './e2e/ports.ts'

const AUTH_FILE = authFile()
const WORKERS = Number(process.env.E2E_WORKERS ?? 4)
const TOUCH_SPECS = /(mobile|tablet)-.*\.spec\.ts/

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  workers: WORKERS,
  // The perf budget runs as its own non-blocking CI job (PERF=1); shared runners are too noisy to gate on.
  grepInvert: process.env.CI && !process.env.PERF ? /@perf/ : undefined,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['line'], ['html', { open: 'never' }]] : 'list',
  globalSetup: './e2e/global-setup.ts',
  use: { baseURL: `http://localhost:${WEB_PORT}`, storageState: AUTH_FILE, extraHTTPHeaders: { 'x-doggynote-protocol': '4' },
    // The site's CSP breaks PNG export of outlined stickers. Remove this with that fix.
    bypassCSP: true },
  // WebKit is what Tauri runs on macOS; Chromium is what most share-link viewers use.
  // Phones and tablets run their own specs (mobile-*.spec.ts, tablet-*.spec.ts) with real touch emulation.
  projects: [
    { name: 'webkit', testIgnore: TOUCH_SPECS, use: { ...devices['Desktop Safari'], storageState: AUTH_FILE } },
    { name: 'chromium', testIgnore: TOUCH_SPECS, use: { ...devices['Desktop Chrome'], storageState: AUTH_FILE } },
    { name: 'mobile-webkit', testMatch: /mobile-.*\.spec\.ts/, use: { ...devices['iPhone 15 Pro'], storageState: AUTH_FILE } },
    { name: 'mobile-chromium', testMatch: /mobile-.*\.spec\.ts/, use: { ...devices['Pixel 7'], storageState: AUTH_FILE } },
    { name: 'tablet-webkit', testMatch: /tablet-.*\.spec\.ts/, use: { ...devices['iPad Pro 11'], storageState: AUTH_FILE } },
  ],
  // The production build served by the real Worker, one per Playwright worker, each on a
  // fresh local D1 + R2 with users rex (admin) and fido. The desktop flavour of the build
  // and the link-preview fixtures come with it, so tests never touch the internet.
  webServer: {
    command: `E2E_WORKERS=${WORKERS} node --experimental-strip-types --no-warnings e2e/serve.mjs`,
    url: `${FIXTURES}/og.html`,
    // Never reused: every run gets fresh databases.
    reuseExistingServer: false,
    timeout: 180_000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  },
})
