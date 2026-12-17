import type { Metadata } from 'next'
import { LegalShell } from '@/components/LegalShell'

export const metadata: Metadata = {
  title: 'Support — Flavr',
  description: 'How Flavr picks a restaurant, and how to get help with it.',
}

const CONTACT = process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? 'coffee@stainz.co.uk'

export default function SupportPage() {
  return (
    <LegalShell title="Support" updated="17 December 2026">
      <p>
        Flavr answers one question: where should I eat tonight? You set a few preferences, tap
        spin, and get exactly one restaurant — the one a food-obsessed local would send you to,
        rather than the one with the biggest marketing budget.
      </p>

      <h2>How the pick is made</h2>
      <p>
        Flavr deliberately works against popularity. A restaurant with forty thousand reviews
        is not forty times better than one with four hundred; it is better marketed. So ratings
        are shrunk towards the local average when a place has few reviews, compared against
        other restaurants in the same neighbourhood rather than against the whole city, and
        then weighed alongside what reviewers actually <em>say</em> — whether they come back,
        whether they live nearby, whether they talk about the food or the photographs.
      </p>
      <p>
        Every recommendation shows its own reasoning. Tap <strong>Why this one?</strong> to see
        the score broken into its parts and the evidence behind each.
      </p>

      <h2>Common questions</h2>

      <h3>It keeps suggesting places that are far away</h3>
      <p>
        Check the distance control on the main screen. If it is set to <em>Anywhere</em>, Flavr
        searches all of London. Set it to 1 km or 2 km to stay local.
      </p>

      <h3>It will not use my location</h3>
      <p>
        Location is optional and off until you allow it. To turn it on, open{' '}
        <strong>Settings → Flavr → Location</strong> and choose <em>While Using the App</em>.
        You can also skip it entirely and pick a neighbourhood by name.
      </p>

      <h3>I got a chain, and I did not want one</h3>
      <p>
        Open the filters and check the chain settings. Flavr classifies restaurants by how many
        branches an operator runs and lets you exclude them by tier. If it has misclassified
        somewhere — a genuine independent flagged as a chain, or the reverse — please tell us;
        those corrections are applied by hand and they are genuinely useful.
      </p>

      <h3>A restaurant has closed, or the details are wrong</h3>
      <p>
        Restaurant information comes from Google and can lag behind reality. Send us the name
        and what is wrong and we will correct it.
      </p>

      <h3>How do I delete my data?</h3>
      <p>
        Delete the app. The identifier linking any records to you lives only on your device.
        See the <a href="/privacy/">privacy policy</a> for the full detail, including how to
        have server-side records removed too.
      </p>

      <h2>Reporting a problem</h2>
      <p>
        Email <a href={`mailto:${CONTACT}`}>{CONTACT}</a>. If something looks wrong with a
        specific recommendation, including the restaurant name and roughly when you spun makes
        it much faster to track down.
      </p>

      <h2>Privacy</h2>
      <p>
        Flavr has no accounts and no advertising, and collects no personal information. The{' '}
        <a href="/privacy/">privacy policy</a> sets out exactly what is stored.
      </p>
    </LegalShell>
  )
}
