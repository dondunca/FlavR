import type { Metadata, Viewport } from 'next'
import { Archivo, DM_Mono, Instrument_Serif } from 'next/font/google'
import './globals.css'

/**
 * Three typefaces, three jobs: a high-contrast editorial serif for restaurant
 * names, a grotesque with some grit for the interface, and a technical mono
 * for anything numeric. The mono is what keeps the scores from reading as
 * marketing copy.
 */
const instrument = Instrument_Serif({
  variable: '--font-instrument',
  subsets: ['latin'],
  weight: '400',
  style: ['normal', 'italic'],
})

const archivo = Archivo({
  variable: '--font-archivo',
  subsets: ['latin'],
})

const dmMono = DM_Mono({
  variable: '--font-dm-mono',
  subsets: ['latin'],
  weight: ['300', '400', '500'],
})

export const metadata: Metadata = {
  title: 'Flavr',
  description:
    'Stop deciding. One genuinely great restaurant, chosen the way a food-obsessed local would choose it.',
  applicationName: 'Flavr',
  appleWebApp: {
    capable: true,
    title: 'Flavr',
    statusBarStyle: 'black-translucent',
  },
  formatDetection: { telephone: false },
}

export const viewport: Viewport = {
  themeColor: '#0e0c0b',
  // The app is a fixed-height mobile canvas; zooming breaks the spin reel.
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  // Inside the iOS shell the web layer runs edge to edge, so the safe areas
  // have to be exposed to CSS or content slides under the notch and the home
  // indicator.
  viewportFit: 'cover',
}

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html
      lang="en-GB"
      className={`${instrument.variable} ${archivo.variable} ${dmMono.variable} h-full antialiased`}
    >
      <body className="min-h-full">{children}</body>
    </html>
  )
}
