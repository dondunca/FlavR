import type { Metadata } from 'next'
import { LegalShell } from '@/components/LegalShell'

export const metadata: Metadata = {
  title: 'Privacy Policy — Flavr',
  description: 'What Flavr collects, why, and how to have it deleted.',
}

/**
 * Written from the schema in `supabase/migrations/0001_init.sql` rather than
 * from a template, so every claim here is checkable against a table.
 */
const CONTACT = process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? 'coffee@stainz.co.uk'

export default function PrivacyPage() {
  return (
    <LegalShell title="Privacy Policy" updated="17 December 2026">
      <p>
        Flavr recommends one restaurant at a time. It has no accounts, no sign-in, and no
        advertising. This page describes everything it collects and why.
      </p>

      <h2>The short version</h2>
      <p>
        Flavr does not know who you are. There is no name, no email address, and no phone
        number anywhere in the system, because the app never asks for one. It does not contain
        any third-party advertising, analytics, or tracking software.
      </p>

      <h2>What is collected</h2>

      <h3>A random device identifier</h3>
      <p>
        The first time you open Flavr it generates a random identifier — a string such as{' '}
        <code>u_3f29…</code> — and stores it on your device. It is not derived from your
        hardware, your Apple ID, or any advertising identifier, and it is not shared with
        anyone. Its only purpose is to let the app learn your taste across sessions. Deleting
        the app, or clearing its data, destroys it permanently, and a fresh one is generated
        next time.
      </p>

      <h3>Location, if you allow it</h3>
      <p>
        If you grant location access, Flavr reads your coordinates to find restaurants near
        you. You can refuse, and the app still works — you then choose a neighbourhood from a
        list instead. Location is used while the app is open and never in the background. The
        coordinates you searched from are recorded with the search itself, as described below.
      </p>

      <h3>What you searched for and what you thought of it</h3>
      <p>Each spin records the filters you chose, the point you searched from, how many
        restaurants qualified, which one was picked, and why. If you react to a
        recommendation, or tell the app how a visit went, that reaction is recorded against
        the restaurant. All of it is attached to the random identifier above and to nothing
        else.
      </p>
      <p>
        This is what makes the recommendations improve: the app builds a private taste profile
        from your own reactions and uses it to weight future picks.
      </p>

      <h2>What is never collected</h2>
      <ul>
        <li>Your name, email address, phone number, or date of birth.</li>
        <li>Your contacts, photos, calendar, microphone, or camera.</li>
        <li>Your advertising identifier (IDFA). Flavr does not request tracking permission.</li>
        <li>Background or continuous location.</li>
      </ul>

      <h2>Who else sees it</h2>
      <p>
        Nobody. Flavr does not sell, rent, license, or share your data, and there is no
        advertising network, data broker, or analytics provider in the app.
      </p>
      <p>Two companies necessarily handle traffic in order for the app to work:</p>
      <ul>
        <li>
          <strong>Vercel</strong> hosts the service, so it processes the network requests your
          device makes, including its IP address, as any web host does.
        </li>
        <li>
          <strong>Google</strong> supplies the underlying restaurant information. Flavr asks
          Google about <em>restaurants</em>, never about you — your identifier, your reactions,
          and your taste profile are never sent to Google or to any other third party.
        </li>
      </ul>
      <p>
        Your data may be disclosed if we are legally compelled to do so, which has not
        happened.
      </p>

      <h2>Keeping and deleting it</h2>
      <p>
        Search and reaction history is kept only while it is useful for making recommendations,
        and is deleted when it is not.
      </p>
      <p>
        You can erase everything the app holds about you at any time by deleting Flavr from
        your device: the identifier that links the records to you is stored only on the device,
        so destroying it leaves nothing that can be traced back. If you would like the
        server-side records removed as well, email the identifier to{' '}
        <a href={`mailto:${CONTACT}`}>{CONTACT}</a> and they will be deleted within 30 days.
      </p>

      <h2>Children</h2>
      <p>
        Flavr is not directed at children under 13 and does not knowingly collect anything from
        them.
      </p>

      <h2>Where data is handled</h2>
      <p>
        Flavr is operated from the United Kingdom and its data is processed on servers in the
        European Union and the United States. If you are in the UK or EEA, the lawful basis for
        the processing described here is legitimate interest — namely, operating the service
        you asked for — and you have the right to access, correct, or erase your data using the
        contact address above.
      </p>

      <h2>Changes</h2>
      <p>
        If this policy changes, the date at the top of this page changes with it, and material
        changes will be announced in the app.
      </p>

      <h2>Contact</h2>
      <p>
        Questions about any of this: <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.
      </p>
    </LegalShell>
  )
}
