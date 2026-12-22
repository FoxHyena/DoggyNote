import { serveExtension } from './extensionPage.ts'

// A Worker of its own, so extensions never run on the address that has people's sessions and
// boards (rule 11 in CLAUDE.md). It only reads published files, and has no database, secrets or API.
export default {
  async fetch(request: Request, env: { BUCKET: R2Bucket }): Promise<Response> {
    if (request.method !== 'GET') return new Response('Not allowed', { status: 405 })
    return serveExtension(env.BUCKET, new URL(request.url))
  },
}
