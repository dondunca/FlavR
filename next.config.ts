import type { NextConfig } from 'next'

/**
 * One codebase, two outputs.
 *
 * The web build is the full Next application: pages plus the route handlers
 * that are the recommendation API. The mobile build (`MOBILE_BUILD=1`) is a
 * static export of the pages only, which is what Capacitor packages into the
 * iOS binary; `scripts/build-mobile.sh` moves the server-only routes aside
 * before calling it, because `output: 'export'` cannot emit a route handler.
 *
 * The iOS shell then talks to the deployed web build over HTTPS, so the two
 * outputs are a client and a server rather than two copies of the app.
 */
const isMobile = process.env.MOBILE_BUILD === '1'

/**
 * The iOS web layer is served from `capacitor://localhost`, so every call it
 * makes to the API is cross-origin and preflighted. Only the two endpoints
 * the app actually uses are opened up — `/api/admin` has unauthenticated
 * POST mutations behind it and stays same-origin only.
 */
const CORS_HEADERS = [
  { key: 'Access-Control-Allow-Origin', value: '*' },
  { key: 'Access-Control-Allow-Methods', value: 'POST, GET, OPTIONS' },
  { key: 'Access-Control-Allow-Headers', value: 'Content-Type' },
  { key: 'Access-Control-Max-Age', value: '86400' },
]

const nextConfig: NextConfig = {
  ...(isMobile
    ? {
        output: 'export' as const,
        // Emit `privacy/index.html` rather than `privacy.html`. Inside the
        // iOS bundle there is no server to rewrite an extensionless path, so
        // a link to `/privacy/` has to resolve to a file that exists. On the
        // web build Next redirects `/privacy/` to `/privacy`, so the same
        // links work in both.
        trailingSlash: true,
        // The export has no server, so there is nothing to optimise images on
        // demand. Nothing in the app uses next/image today; this keeps the
        // export from failing the day something does.
        images: { unoptimized: true },
        distDir: '.next-mobile',
      }
    : {
        async headers() {
          return [
            { source: '/api/spin', headers: CORS_HEADERS },
            { source: '/api/feedback', headers: CORS_HEADERS },
          ]
        },
      }),

  /**
   * Next 16 blocks cross-origin requests for dev resources by default, and
   * treats a host other than the one `next dev` printed as cross-origin — so
   * opening the app on 127.0.0.1 or a LAN address silently fails to load the
   * client chunks and the page never hydrates. Buttons render but do nothing.
   *
   * These entries cover local aliases and private LAN ranges so the app can be
   * opened from a phone on the same network, which is the whole point of a
   * mobile-first build. Development only — it has no effect on a production
   * build.
   */
  allowedDevOrigins: ['127.0.0.1', 'localhost', '192.168.0.0/16', '10.0.0.0/8'],
}

export default nextConfig
