# Reddit Data API — access request draft

Reddit closed self-service OAuth registration under the Responsible Builder
Policy. New credentials now require an approved request. This file is the
prepared answer set; paste the relevant sections into the developer request
form linked from the r/redditdev announcement.

Route: **Developer** (not Researcher, not Moderator). Restaurant Roulette is a
third-party app that reads public Reddit content; it is not an academic study
and it does not run inside a subreddit, so Devvit does not cover the use case.

---

## Short description

Restaurant Roulette is a personal, non-commercial London restaurant picker. It
uses Reddit as a *quality signal*, not as a content source: for a restaurant
that has already been found via Google Places or Yelp, it checks whether real
Londoners recommend it in public threads, and weights that above star ratings.

The product exists to counter popularity bias — to surface places locals
actually push rather than whatever ranks first on Google. Reddit is the only
source where that distinction is visible, because a comment answering "best
tacos in London?" is a different signal from a restaurant's own marketing.

## What the app does with the data

For each candidate restaurant:

1. One search across a fixed set of London subreddits for the restaurant name.
2. Up to four of the resulting threads opened to read comments.
3. Each mention is classified — organic recommendation vs. self-promotion,
   sentiment, "underrated"/"overrated" language, dishes named — and collapsed
   into a numeric signal that feeds the ranking.

Reddit content is never republished as a feed. The UI shows a short excerpt
(max 400 characters) with attribution to the subreddit when explaining why a
restaurant was picked, in the same way a citation works.

## Technical detail

| Item | Value |
|---|---|
| Auth | OAuth2 `client_credentials` (app-only, no user login) |
| Access | Read-only. No posting, commenting, voting, messaging or moderation |
| Endpoints | `GET /r/{subreddits}/search`, `GET {permalink}.json` |
| Subreddits | r/london, r/LondonFood, r/AskLondon, r/unitedkingdom, r/CasualUK |
| Request volume | ≤5 requests per restaurant lookup; hobby-scale traffic, far below the ~100 req/min ceiling |
| User-Agent | Descriptive and stable, identifying the app and contact |
| Storage | Derived numeric signals + short excerpts cached locally (SQLite), one row per restaurant per source, overwritten on each refetch. No bulk archive or growing corpus of Reddit content |
| Redistribution | None. Data is not resold, syndicated, or shared with third parties |
| Model training | None. Reddit content is not used to train or fine-tune any model |
| Ads / profiling | None. No user tracking, no ad targeting, no PII collected from Reddit |

## Compliance notes worth stating explicitly

- Single account, single app, single use case — no parallel registrations.
- Usernames are counted for a distinct-recommender metric and are not stored
  or displayed alongside content.
- Deletions: the cached row for a restaurant is overwritten on every refetch,
  so content removed on Reddit drops out rather than accumulating. Nothing is
  appended to a permanent archive.
- Rate limits and `Retry-After` are respected; failures degrade gracefully to
  the app's non-Reddit scoring path rather than retrying aggressively.

---

## After approval

Set in the environment (see DEPLOY.md):

```
REDDIT_CLIENT_ID=
REDDIT_CLIENT_SECRET=
REDDIT_USER_AGENT=restaurant-roulette/0.1 (by /u/<your-username>)
```

Then verify the live adapter with `npm run sources` before trusting any
Reddit-derived score — the adapter is written against the API contract but has
never run against real credentials.
