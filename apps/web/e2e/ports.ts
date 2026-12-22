// Ports used only by e2e, so a dev server or a hand-started Worker (5173/8787)
// is never mistaken for the test servers. E2E_PORT_OFFSET moves them all, so two
// checkouts can run their suites side by side without reusing each other's servers.
const OFFSET = Number(process.env.E2E_PORT_OFFSET ?? 0)
/** How many. Set E2E_WORKERS rather than passing --workers, so the servers match (global-setup.ts checks). */
export const WORKERS = Number(process.env.E2E_WORKERS ?? 4)
/** Each Playwright worker has a Worker and database of its own, so tests never share data at the same time. */
const SLOT = Number(process.env.TEST_PARALLEL_INDEX ?? 0)
export const portsFor = (slot: number) => ({ app: 5175 + OFFSET + slot * 10, desktop: 4174 + OFFSET + slot * 10 })
/** The Worker, which also serves the web build, as in production. */
export const WEB_PORT = portsFor(SLOT).app
export const API_PORT = WEB_PORT
/** The desktop flavour of the build, standing in for tauri://localhost. */
export const DESKTOP_PORT = portsFor(SLOT).desktop
/** The address baked into that build; serve.mjs swaps in each worker's own. */
export const DESKTOP_API = 'http://localhost:1'
/** fixture-server.mjs: link previews and other pages tests fetch instead of the internet. Stateless, so shared. */
export const FIXTURE_PORT = 5180 + OFFSET
export const FIXTURES = `http://localhost:${FIXTURE_PORT}`
/** rex's saved session on this worker's own Worker (global-setup.ts). */
export const authFile = (slot = SLOT) => `e2e/.auth/rex-${slot}.json`
/** The extension kit's preview (extension-kit.spec.ts), which uses this port and the next three. */
export const KIT_PORT = 5300 + OFFSET + SLOT * 10
