import type { CapacitorConfig } from '@capacitor/cli'

/**
 * The iOS shell.
 *
 * Capacitor serves the static export from `capacitor://localhost` inside a
 * WKWebView. It is not a browser pointed at the website: the entire interface
 * is compiled into the binary and only the recommendation API is fetched over
 * the network, which is what keeps the app launching instantly offline-cold
 * and keeps Apple's "minimum functionality" guideline satisfied.
 *
 * `webDir` is produced by `scripts/build-mobile.sh`, never by `next build`.
 */
const config: CapacitorConfig = {
  appId: 'com.flavlab.flavr',
  appName: 'Flavr',
  webDir: 'out',
  ios: {
    // The design is a dark, fixed mobile canvas; a white flash between the
    // launch screen and first paint is very visible against it.
    backgroundColor: '#0e0c0b',
    // Let the web layer handle its own safe areas — `viewportFit: 'cover'` in
    // the Next layout plus env(safe-area-inset-*) in CSS, rather than the
    // webview inseting the whole document and leaving dead bars.
    contentInset: 'never',
    // The app has nothing to scroll past its own edges; bouncing exposes the
    // webview background and breaks the printed-page illusion.
    scrollEnabled: true,
  },
  server: {
    // Served from the bundle. Set `url` here only to point a debug build at a
    // dev server — never in a build submitted to App Review.
    androidScheme: 'https',
    iosScheme: 'capacitor',
  },
}

export default config
