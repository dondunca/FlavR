# Flavr for iOS — build and submit

## What this is

Not a browser pointed at the website. The whole interface is compiled into the
binary and only the recommendation API is fetched over the network:

```
  iOS binary                                    Vercel
┌──────────────────────────┐                 ┌───────────────────────┐
│ WKWebView                │   POST /api/…   │ Next route handlers   │
│   capacitor://localhost  │ ──────────────► │   /api/spin           │
│   static export of the   │ ◄────────────── │   /api/feedback       │
│   Next pages             │      JSON       │ corpus snapshot       │
└──────────────────────────┘                 └───────────────────────┘
```

It launches instantly with no network, and the only round trip is the spin
itself. That is also what keeps it clear of App Review guideline 4.2
("minimum functionality"), which a thin wrapper around a web page is not.

One codebase produces both halves. `next build` makes the server; `MOBILE_BUILD=1`
makes the static client. `scripts/build-mobile.sh` moves `app/api` and
`app/admin` aside for the duration, because `output: 'export'` cannot emit a
route handler and the engine dashboard has no business in a shipped app.

## Building

```bash
NEXT_PUBLIC_API_BASE=https://flavr-london.vercel.app scripts/build-mobile.sh
npx cap sync ios
open ios/App/App.xcodeproj
```

`NEXT_PUBLIC_API_BASE` is baked into the bundle at build time. Change the
backend URL and you must rebuild and re-sync — it is not read at runtime.

Command-line build, no Xcode UI:

```bash
cd ios/App && xcodebuild -project App.xcodeproj -scheme App \
  -configuration Release -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' build
```

Regenerate the icon and launch image after editing `design/*.svg`:

```bash
scripts/make-app-icons.sh && npx cap sync ios
```

## Already configured

| | |
| --- | --- |
| Bundle ID | `com.flavlab.flavr` |
| Display name | Flavr |
| Version / build | 1.0 / 1 |
| Orientation | Portrait only — the layout is a fixed mobile canvas |
| Appearance | Forced dark; the design has no light mode |
| Location string | `NSLocationWhenInUseUsageDescription`, when-in-use only |
| Encryption | `ITSAppUsesNonExemptEncryption = false` (HTTPS only), so App Review stops asking |
| Devices | iPhone only (`TARGETED_DEVICE_FAMILY = 1`). The layout is a fixed portrait phone canvas, so shipping it universal would mean an iPad build that looks stretched and an extra set of iPad screenshots to supply |
| App icon | 1024×1024, **no alpha channel** — Apple rejects icons that have one |
| Launch screen | Ink background with the wordmark, so there is no white flash |
| Privacy policy | `/privacy` |
| Support page | `/support` |

## Before you can submit

**1. Deploy the backend.** The current production deployment predates the CORS
headers, so the iOS app cannot call it — a cross-origin request from
`capacitor://localhost` is blocked without `Access-Control-Allow-Origin`. The
CLI session has expired:

```bash
npx vercel login
npx vercel --prod
```

Then confirm the preflight is answered:

```bash
curl -sI -X OPTIONS https://flavr-london.vercel.app/api/spin \
  -H 'Origin: capacitor://localhost' -H 'Access-Control-Request-Method: POST' \
  | grep -i access-control
```

Three `access-control-*` headers means the app will work. Nothing means the
deploy did not land.

**2. Set a signing team.** Xcode → App target → Signing & Capabilities → Team.
`DEVELOPMENT_TEAM` is deliberately unset in the project so it does not carry
someone else's ID. It is the only build setting still missing.

**3. Contact address — done.** `/privacy` and `/support` both show
`coffee@stainz.co.uk`, the Stainz support address for the app portfolio.
`NEXT_PUBLIC_CONTACT_EMAIL` still overrides it per-environment if a
Flavr-specific mailbox is ever wanted.

**4. Replace the demo corpus.** The app currently serves 219 real London
restaurant names with *generated* ratings and review counts, and says so in a
banner on the home screen. Shipping that is the weakest part of the launch.
With the live Google key:

```bash
# try it somewhere harmless first — this overwrites the committed corpus
INGEST_REQUEST_BUDGET=600 npm run snapshot -- --live --radius-km=4 \
  --out=/tmp/try.json
```

The script refuses to write unless ≥90% of what it found was fully enriched,
which is the check that stops a half-ingested corpus from ranking demo data
above real restaurants. Widen `--radius-km` only as far as the budget covers.
When the result looks right, rerun without `--out`, then redeploy and rebuild
the app.

## App Store Connect

Create the record at appstoreconnect.apple.com with:

- **Category** Food & Drink
- **Age rating** 4+
- **Privacy policy URL** `https://flavr-london.vercel.app/privacy`
- **Support URL** `https://flavr-london.vercel.app/support`
- **Screenshots** 6.7" iPhone is mandatory. Capture the home screen, a result
  with its score, and the "Why this one?" sheet — the explanation panel is the
  product's actual argument and is what makes it look unlike every other
  restaurant app.

### Privacy nutrition labels

Answer these from `app/api/*` and the schema, not from habit:

| Question | Answer |
| --- | --- |
| Collects data? | Yes |
| Precise location | Collected, **not** linked to identity, used for App Functionality |
| Identifiers | A random app-generated ID. Not the IDFA, not linked to a real identity |
| Usage data | Product interaction (spins, reactions), used for App Functionality and Personalisation |
| Tracking | **No.** There is no ad network, no analytics SDK, no IDFA, so no App Tracking Transparency prompt |
| Third-party advertising | None |

`services/db/*` and `supabase/migrations/0001_init.sql` are the authority for
what is stored: an anonymous id, feedback rows, spin rows, and a derived taste
graph. No email, no name, no contacts.

## Known risks at review

- **Guideline 4.2, minimum functionality.** Mitigated by bundling the whole UI
  and by the recommendation engine being genuine work rather than a list.
- **Guideline 5.1.1, data collection.** Location is optional and the app is
  fully usable without it — that is the thing reviewers check. Do not make it
  mandatory.
- **The demo-data banner.** A reviewer who reads it may reasonably ask whether
  the app does what the listing claims. See step 4.


## Build order

`scripts/build-mobile.sh` and `next build` both write under `.next`, and the
mobile export leaves the server build's chunks inconsistent. Running the mobile
build while `next start` is serving produces `ChunkLoadError` and a 500 from
`/api/spin` that looks like an application bug and is not one.

Build the mobile bundle first, or rebuild the server afterwards:

```bash
NEXT_PUBLIC_API_BASE=https://flavr-london.vercel.app scripts/build-mobile.sh
npm run build          # restores .next for the server
```

## Screenshots

Captured at 1320 × 2868 and committed under `design/screenshots/`. See
[APPSTORE.md](APPSTORE.md) for which three make up the set and how to
regenerate them from a simulator.

## The provenance rule

The app serves a generated corpus over real restaurant names, which makes one
rule load-bearing: **a figure, a quote or an award is only ever attributed to a
named third party when it came from that third party.**

Three guards enforce it, all covered by `tests/safeguards.test.ts`:

- Reddit excerpts are quoted only when the adapter is live *and* the mention
  carries a `reddit.com` permalink. The test is positive on purpose — the
  earlier `permalink !== null` form passed `undefined`, and generated excerpts
  were served under real r/london bylines for real, named restaurants.
- Editorial citations are suppressed entirely unless an editorial provider is
  live, because a Bib Gourmand is a real award and a Time Out review is a real
  publication's byline.
- Every source row in "Why this one?" carries a `demo` label derived from the
  record's own provenance stamp, not from configuration. A Google API key can
  be present while the corpus being served is still the snapshot, so
  configuration alone let invented review counts show up unlabelled.

Replacing the corpus with live data (step 4 above) is what retires the labels.
Until then they are the thing that keeps the listing honest.

## Signing

Team **Stainz ltd — `LQ5XQ86UDR`** (company). There is also a free
"Flaviu Dunca (Personal Team)" — `S5EDD7U6QL` — on this Mac. It cannot reach
the App Store, so check `DEVELOPMENT_TEAM` if a build ever signs with it.

Two things in the Capacitor template fought the archive:

- `CODE_SIGN_IDENTITY = "iPhone Developer"` was pinned at project level. With
  automatic signing that forces the development path, and pinning
  `"Apple Distribution"` instead just trades it for a conflicting-settings
  error. The Release pin is removed; automatic signing decides.
- `xcodebuild archive` still asks for a *development* profile, which needs at
  least one registered device. The team has none, and registering a phone to
  ship to the App Store is backwards.

So the archive is built unsigned and the **export** signs it. Distribution
profiles need no devices, which is what makes this work:

```sh
xcodebuild -project App.xcodeproj -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -archivePath Flavr.xcarchive archive \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO

xcodebuild -exportArchive -archivePath Flavr.xcarchive \
  -exportOptionsPlist ExportOptions.plist -exportPath export \
  -allowProvisioningUpdates
```

`ExportOptions.plist` uses `method = app-store-connect`,
`teamID = LQ5XQ86UDR`, `signingStyle = automatic`.

Verify before uploading — the authority must say Stainz and `get-task-allow`
must be false, or it is a debug build wearing a release name:

```sh
codesign -dvv Payload/App.app        # Apple Distribution: Stainz ltd
```

## Screenshot sizes

App Store Connect no longer takes 6.9" (1320 × 2868) as the iPhone set. The
only iPhone slot is now **"iPhone with Dynamic Island (medium display)"**,
covering 6.1" and 6.3", and it accepts **1206 × 2622** or 1179 × 2556. A
1320 × 2868 upload is rejected outright with "File dimensions are invalid".

Apple scales that one set down to every smaller iPhone, so a single size is
enough. `design/screenshots/6.3/` holds the uploaded set, derived from the
6.9" captures:

```sh
sips -z 2622 1206 01-home-1320x2868.png --out 6.3/01-home-1206x2622.png
```

The aspect ratios differ by 0.06% (0.46025 vs 0.45996), which is why the
rescale is safe. Capturing natively at 402 × 874 CSS pixels at 3x would be
sharper if the listing ever needs it.
