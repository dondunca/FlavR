import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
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
