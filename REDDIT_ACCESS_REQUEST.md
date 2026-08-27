# Reddit Data API — access request

> **Outcome: DECLINED (August 2026).**
>
> Reddit replied that the submission "is not in compliance with Reddit's
> Responsible Builder Policy and/or lacks necessary details", without saying
> which. No credentials were issued, and no Reddit code path has ever run
> against the live API.
>
> The engine does not depend on this. `localLove` was rebuilt to read
> repeat-visit and residency language out of Google review text — see
> `textLocalLove` in `services/intelligence/reviewIntelligence.ts` — which
> restored the component and, across 113 live restaurants, sharpened the
> popularity correlation from -0.092 to -0.182 rather than merely patching a
> hole.
>
> The adapter and this document are kept because the request can be resubmitted
> with a stronger case later. What the application visibly lacked: a deployed
> public URL, a published privacy policy, and a named organisation behind it.

Submitted through the Reddit Help "Data Access Request" ticket form:

    https://support.reddithelp.com/hc/en-us/requests/new?ticket_form_id=14868593862164&tf_42139884615700=api_request_type_developer_clone

Role: **I'm a developer**
Inquiry: **I'm a developer and want to build a Reddit App that does not work
in the Devvit ecosystem.**

The exact answers submitted are recorded below, field by field, so that any
future change to the adapter can be checked against what we told Reddit.

---

## Reddit account name

_(your Reddit username, no `u/`)_

## Provide a link to source code or platform that will access the API.

_(public GitHub repo for this project)_

## What benefit/purpose will the bot/app have for Redditors?

Restaurant Roulette is a free, non-commercial London restaurant picker. It uses
Reddit as a quality signal rather than as a content source: for a restaurant
already found via Google Places or Yelp, it checks whether Londoners actually
recommend it in public threads, and weights that above star ratings.

The benefit to Redditors is that the community's own recommendations are
treated as the authoritative signal. The product exists specifically to counter
popularity bias - to surface places locals push rather than whatever ranks
first on Google - and Reddit is the only source where that distinction is
visible, because a comment answering "best tacos in London?" is a fundamentally
different signal from a restaurant's own marketing. Every pick quotes the
supporting recommendations and links each one back to the original comment on
reddit.com, so Reddit is credited as the source and receives the traffic the
recommendation generates.

The app is strictly read-only. It never posts, comments, votes, messages, or
takes any moderation action.

## Provide a detailed description of what the Bot/App will be doing on the Reddit platform.

Read-only enrichment of restaurants that have already been found elsewhere.
Reddit is never used for discovery - the adapter's `search()` function
deliberately returns nothing, because Reddit has no geographic index. Google
and Yelp find candidates; Reddit only tells us which of them locals actually
push.

Per restaurant lookup:

1. One search request across a fixed set of five London subreddits for the
   restaurant name.
2. Up to four of the resulting threads opened to read comments (hard-coded
   limit, `MAX_THREADS`).
3. Each mention is classified - organic recommendation vs. self-promotion,
   sentiment, "underrated"/"overrated" language, dishes named - and collapsed
   into a numeric signal that feeds the ranking.

Technical detail:

- Auth: OAuth2 `client_credentials` (app-only, no user login, no user data).
- Endpoints: `GET /r/{subreddits}/search` and `GET {permalink}.json`. Nothing else.
- Volume: max 5 requests per restaurant lookup, hobby-scale traffic, far below
  the documented rate limit. Rate limits and `Retry-After` are respected, and
  failures degrade to the non-Reddit scoring path rather than retrying hard.
- User-Agent: descriptive and stable, identifying the app and its owner.
- Storage: derived numeric signals plus short excerpts (max 400 characters),
  cached in SQLite as one row per restaurant per source, overwritten on each
  refetch. No bulk archive, no growing corpus.
- Display: excerpts appear only as an attributed citation in the "why this
  restaurant" explanation - at most three per restaurant, each labelled with
  its subreddit and thread title and hyperlinked to the original comment on
  reddit.com. Never a browsable feed of Reddit content. A mention that cannot
  be linked back is never quoted, only counted.

Explicit commitments: no resale, licensing or redistribution of Reddit data; no
use of Reddit data to train or fine-tune any ML/AI model; no ad targeting or
user profiling; no inference of sensitive characteristics and no attempt to
re-identify any Redditor. Usernames are counted only to produce a "distinct
recommenders" number and are not stored or displayed alongside content. Single
app, single account, single use case - no parallel registrations.

## What is missing from Devvit that prevents building on that platform?

Devvit hosts apps that run inside Reddit and are installed to a subreddit by
that subreddit's moderators. Restaurant Roulette is an external consumer web
application: it has no subreddit, it would not be installed anywhere, and its
users are people deciding where to eat in London rather than members of any
community. There is no in-Reddit surface, UI, or moderation function for Devvit
to host.

The app also needs to read across five unaffiliated public subreddits that it
does not own or moderate, which Devvit's per-subreddit installation model does
not provide.

In short, the only capability required is read-only search over public content
from outside the platform, which is the one thing Devvit is not designed to do.
If any part of this can in fact be served by Devvit, I would genuinely welcome
being pointed at it.

## What subreddits do you intend to use the bot/app in?

r/london, r/LondonFood, r/AskLondon, r/unitedkingdom, r/CasualUK - read-only
searches and comment reads only. The app is not installed in, and never posts
to, any subreddit.

## If applicable, what username will you be operating this Bot/App under?

Not applicable - the app authenticates with `client_credentials` and does not
operate under a user account.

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
