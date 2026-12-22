# App Store Connect — Flavr 1.0

Everything App Store Connect asks for, written out so the submission is a
copy-paste job rather than a drafting job. Character counts are Apple's limits
and are checked by `scripts/check-appstore.ts`.

## App information

| Field | Value |
| --- | --- |
| Name | `Flavr: Where to Eat in London` |
| Subtitle | `Local restaurant picks, no ads` |
| Bundle ID | `com.flavlab.flavr` |
| SKU | `flavr-ios-001` |
| Primary category | Food & Drink |
| Secondary category | Travel |
| Age rating | 4+ (no objectionable content; see the questionnaire note below) |
| Price | Free |
| Availability | United Kingdom first. The corpus is London-only, so a worldwide release would ship an app that returns nothing for most of its audience. |
| Copyright | `2026 Stainz` |

If that exact name is taken, the fallback is `Flavr — London Restaurants`.
The name must be unique across the whole App Store, not just the category, so
check it in App Store Connect before building the record around it.

## URLs

| Field | Value |
| --- | --- |
| Privacy policy URL | `https://flavr-london.vercel.app/privacy` |
| Support URL | `https://flavr-london.vercel.app/support` |
| Marketing URL | leave blank for 1.0 |

Both pages are live routes in the same deployment that serves the API. They
must stay reachable for as long as the app is on sale — App Review re-checks
the privacy URL on every update, and a dead link is an immediate rejection.

## Promotional text

Editable without a new build, so it is the right place for anything seasonal.

```
No sponsored placements, no "top 10" lists, no restaurant paying to be seen.
One pick, the reasoning behind it, and a walk to get there.
```

## Description

```
Flavr answers one question: where should I actually eat tonight?

Not the restaurant with the biggest marketing budget. Not the one with the
most reviews, or the one that bought its way to the top of a list. The one a
food-obsessed local would send you to.

HOW IT WORKS

Pick a neighbourhood, or use your location. Say how far you will walk. Hit
spin. You get one restaurant — not forty tabs to compare.

THE SCORE, AND WHY YOU CAN ARGUE WITH IT

Every pick comes with a Flavr Score out of 100 and a breakdown that shows its
working: what each source says, how food quality, local love, value, hidden
gem, authenticity and consistency were rated, and exactly which signals pushed
the number up or down.

Most recommendation apps ask you to trust a ranking. Flavr shows you the
arithmetic and lets you disagree with it.

BUILT AGAINST POPULARITY BIAS

Review counts measure footfall, not cooking. A 30-seat neighbourhood kitchen
and a chain on a tourist thoroughfare are not comparable, and averaging their
star ratings pretends they are. Flavr deliberately corrects for volume, for
tourist traffic and for hype, so the places that get talked about warmly rather
than loudly can win.

HONEST ABOUT ITS OWN DATA

Any figure that was generated rather than measured is labelled "demo" on the
screen where you read it. Flavr never attributes a quote or an award to anyone
who did not say it.

NO ACCOUNT, NO TRACKING

No sign-up, no email, no password. No advertising SDK, no analytics SDK, no
third-party tracker. Your taste profile is built from your own reactions and
stays tied to an anonymous ID.

Location is optional. The whole app works without it — choose a neighbourhood
by hand and nothing is lost.

London only for now.
```

## Keywords

Apple indexes **name + subtitle + keywords as a single pool** and recombines
words across them into phrases. Three consequences drive every choice below.

A word spent twice is a word wasted. Nothing here repeats `flavr`, `where`,
`eat`, `london`, `local`, `restaurant`, `picks` or `ads`, because the name and
subtitle already own them — and both of those fields are weighted more heavily
than this one.

Singulars only. Apple stems, so `restaurant` already matches `restaurants`.
Spelling the plural out buys nothing and costs a character.

No spaces after the commas, no category name, no `app` and no `free`. The
first wastes one character per keyword; the rest are already indexed or carry
no search intent. `scripts/check-appstore.ts` fails the build on all of these.


```
food,dinner,lunch,dining,guide,finder,discover,hidden,gem,independent,cuisine,decide,nearby,bistro
```

## What's New

Not required for a first release. Leave blank.

## App Review information

| Field | Value |
| --- | --- |
| Sign-in required | **No.** There is no account system at all. |
| Contact | Flaviu Dunca · `coffee@stainz.co.uk` |
| Demo account | Not applicable |

Review notes — say this plainly rather than letting a reviewer discover it:

```
Flavr needs no account; open it and press SPIN.

Location is optional. If you decline the permission prompt the app is fully
usable — pick any neighbourhood from the list instead. Please do test it both
ways.

On data: this first release ships a demonstration corpus. The restaurant
names, neighbourhoods and cuisines are real London restaurants; the ratings,
review counts and mention counts are generated and are not measurements. This
is disclosed in the app, both in a banner on the home screen and with a "demo"
label on each affected figure in the "Why this one?" panel. No quote, award or
editorial citation is ever attributed to a real publication or a real person
unless it came from that source's API.

The interface is compiled into the binary rather than loaded from a website.
The only network request is the recommendation call to our own API.
```

## Privacy nutrition labels

Answer the questionnaire from `app/api/*` and `supabase/migrations/0001_init.sql`,
not from habit. `services/db/*` is the authority for what is stored: an
anonymous ID, feedback rows, spin rows, and a derived taste graph. No email, no
name, no contacts.

| Question | Answer |
| --- | --- |
| Does this app collect data? | Yes |
| Precise location | Collected · **not** linked to identity · App Functionality |
| Coarse location | Not collected |
| Identifiers — User ID | Collected · **not** linked to identity · App Functionality. A random app-generated ID, not the IDFA |
| Usage data — Product interaction | Collected · **not** linked to identity · App Functionality and Personalisation |
| Contact info, health, financial, contacts, browsing history | Not collected |
| Tracking | **No.** No ad network, no analytics SDK, no IDFA, so no App Tracking Transparency prompt |
| Third-party advertising | None |

## Age rating questionnaire

All categories "None". The one that trips people up is **unrestricted web
access** — answer **No**. The app has no in-app browser; "Take me there" and
"View menu" hand the URL to the system, which opens Safari outside the app.

## Export compliance

`ITSAppUsesNonExemptEncryption` is already `false` in `Info.plist`, so App
Store Connect will not ask. The app uses HTTPS and nothing else.

## Screenshots

6.9" iPhone, 1320 × 2868, in `design/screenshots/`. This is the only size
Apple requires — it down-samples for smaller devices.

| Order | File | Why it is in the set |
| --- | --- | --- |
| 1 | `01-home-1320x2868.png` | The premise in one screen: the wordmark, the claim, and one button |
| 2 | `02-result-1320x2868.png` | A single pick with its score and its reasoning |
| 3 | `03-why-1320x2868.png` | The breakdown. This is the product's actual argument and the thing no competitor shows |

`reference-simulator-home-1320x2868.png` is not part of the set — it is the
same home screen captured on a real iPhone 17 Pro Max simulator, kept as proof
the shipped binary renders correctly under the Dynamic Island.

Regenerate from the simulator instead, if you would rather the set carried an
iOS status bar:

```bash
xcrun simctl boot "iPhone 17 Pro Max"
xcrun simctl status_bar booted override --time "09:41" --cellularBars 4 --wifiBars 3 --batteryState charged --batteryLevel 100
xcrun simctl io booted screenshot --type=png shot.png
```

## Order of operations

1. Deploy the backend (`npx vercel login && npx vercel --prod`) and confirm the
   preflight — the app cannot spin until this lands.
2. Set the signing team in Xcode, then Product → Archive.
3. Create the App Store Connect record with the fields above.
4. Upload the build, attach the screenshots, answer privacy and age rating.
5. Submit.

## Content rights

Answered **No** — the app does not contain, show, or access third-party
content. True for v1, which ships the demo corpus: no Google review text, no
Reddit quotes, no third-party images. Restaurant names are factual business
names, not licensed content.

**This flips to Yes** the day the live Google adapter is switched on, because
the app would then display Google's ratings and review counts. Change the
answer before shipping that build.

## What is set in App Store Connect

App ID 6850753563. Recorded 2026-12-22 so the next version does not have to
rediscover it.

| Section | Value |
|---|---|
| Age rating | 4+ (172 countries; Brazil AL, Korea ALL, Vietnam 00+) |
| Content rights | No third-party content |
| Export compliance | Not asked — `ITSAppUsesNonExemptEncryption` is false |
| Privacy data types | Precise Location, User ID, Product Interaction |
| ...all three | Not linked to identity, no tracking |
| Location + User ID | App Functionality |
| Product Interaction | App Functionality + Product Personalisation |
| Availability | United Kingdom only |
| Price | Free |

The privacy section is filled but **not published**. Publishing asserts the
answers are accurate and compliant, which is the account holder's assertion to
make, so it is left for Flaviu. Apple will not accept a submission until it is
published.

## Uploading a build without an API key

`altool` needs an App Store Connect API key or an app-specific password, and
Transporter is not installed. Neither is necessary. `xcodebuild` can upload
using the account Xcode is already signed in to, by changing one key in the
export options:

```
<key>destination</key><string>upload</string>
```

Then:

```
xcodebuild -exportArchive \
  -archivePath ~/Library/Developer/Xcode/Archives/<date>/Flavr.xcarchive \
  -exportPath upload-out \
  -exportOptionsPlist UploadOptions.plist \
  -allowProvisioningUpdates
```

It signs the unsigned archive on the way out, so the archive-unsigned pattern
in `IOS_RELEASE.md` still holds. Build 1.0 (1) went up this way on
2026-12-22 at 19:46 and took about eight minutes, most of it Apple's
analysis step. Expect no progress output until it finishes.

One warning came back and is worth acting on before April 2027: the app was
built with the iOS 26.5 SDK, and from then Apple requires the iOS 27 SDK,
which means Xcode 27.
