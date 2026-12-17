# Reddit data access — where this actually stands

Last checked: **17 December 2026**, live on the Reddit support site.

## The correction

An earlier version of this file said the August 2026 application had been
*declined*, and a later note said the route was *closed entirely*. Both were
wrong, in different directions. What is true:

- The **"I'm a developer"** role the August request was filed under has been
  **removed** from the Data Access Request form. The old deep-link parameter
  (`api_request_type_developer_clone`) still sets a hidden field but matches no
  selectable option, which is why the form looked broken rather than changed.
- The form now offers two roles: **"I'm a researcher"** and **"I'm an
  enterprise partner/commercial developer"**.
- Choosing the enterprise role reveals a **complete, fillable application** —
  and its own Company name field says *"Use n/a if you are an individual"*, so
  it is **not** restricted to large companies. This is the route.
- The **Responsible Builder Policy** (updated 16 December 2026) says all
  developers must build on **Devvit**, and that programmatic activity outside
  Devvit is "strictly limited to explicitly approved use cases". Applying here
  *is* how you ask to be one of those approved cases.

**There is no free tier to sign up for.** The form's required *"What is your
data budget?"* field offers only `< $500/month`, `$500–$5,000/month`,
`$5,000–$100,000/month`, `$100,000+/month`. The lowest band is selected, which
is honest for a project with no data budget, but it should be understood as
entering a paid licensing conversation, not requesting a free key.

## Status: SUBMITTED — 17 December 2026

Sent from the live form; Reddit confirmed with *"Your request was successfully
submitted."* Reddit replies to **coffee@stainz.co.uk**, so the confirmation and
any follow-up land there — watch that inbox.

The Reddit username field turned out to be **optional** (the DOM marks it
`required: false`, despite the visible styling), so the application went
without it. If Reddit asks, supply it in the reply.

Reddit's own wording sets expectations: *"Our team will follow up only if your
proposal meets our criteria."* Silence is a plausible outcome. Nothing in the
product depends on a reply — see the last section.

| Field | Value |
| --- | --- |
| What do you need assistance with | Data Access Request |
| Your email address | coffee@stainz.co.uk |
| Role | I'm an enterprise partner/commercial developer |
| Your Reddit username | *(left blank — optional)* |
| Developer username(s) | *(left blank)* |
| Company name | Stainz |
| Corporate email address | coffee@stainz.co.uk |
| Your full name | Flaviu Dunca |
| Phone number | *(left blank, optional)* |
| Company Website URL | https://stainz.co.uk |
| Company size | Small (1–50 employees) |
| What is your data budget | < $500 /month |

### Your current use of Reddit data

> None. We have never held Reddit API credentials, and no code has ever run
> against the Reddit API. The integration is written but unused and is disabled
> in production. We are asking before accessing anything, as the Responsible
> Builder Policy requires.

### Company description

> Stainz is a small independent software studio based in London, United
> Kingdom, building a portfolio of consumer mobile applications. It sells
> nothing to business customers and operates no advertising, data-brokerage or
> analytics business. Industry: consumer software. Location: London, UK.
> Distribution: the Apple App Store.

### Purpose of the product

Flavr is a free London restaurant recommender for iOS. One tap, one
restaurant. Its purpose is to work against popularity bias: it shrinks ratings
toward the local average when a place has few reviews, compares restaurants
against their own neighbourhood rather than the whole city, and weighs what
reviewers say above how many of them there are. No advertising, no
subscription, no in-app purchase, no paid placement.

### What Reddit data would deliver

Corroboration, attributed and linked. Reddit is **never** used for discovery —
the adapter's search path deliberately returns nothing, because Reddit has no
geographic index. Google Places finds the candidates; Reddit indicates which of
them Londoners actually recommend to each other.

- **Volume:** one search across five London subreddits, at most four threads
  read for comments. **Five requests maximum per restaurant lookup.**
- **Auth:** OAuth2 `client_credentials` — app-only, no user login, no private data.
- **Display:** at most three excerpts, 400 characters each, every one labelled
  with subreddit and thread title and hyperlinked back to reddit.com. A mention
  that cannot be linked is counted but never quoted.
- **Commitments:** no resale or redistribution; no model training; no ad
  targeting or profiling; no re-identification. Usernames counted only for a
  "distinct recommenders" number, never stored beside content or displayed.
  Rate limits and `Retry-After` respected. Read-only — never posts, votes,
  comments, messages or moderates.

### Distribution, audience, and why not Devvit

One free iOS app plus the website. No API, no feed, no export. Hundreds to low
thousands of users expected.

Devvit hosts apps that run *inside* Reddit and are installed to a subreddit by
its moderators. Flavr is an external consumer app: no subreddit, nothing to
install, users are diners rather than community members. It needs to read
across five unaffiliated public subreddits it neither owns nor moderates, which
the per-subreddit installation model does not provide. The application says so
plainly, and invites correction if Devvit does in fact cover it.

## Ticket body

Zendesk auto-filled the subject as "API Access Request" and the description as
the placeholder "Enterprise Request". The description was replaced with a real
summary before sending, since that is the first thing a support agent reads:
what is being asked for, that no Reddit data has ever been used, the volume and
attribution commitments, and why Devvit does not fit — with an explicit
invitation to be corrected or told no.

## The free alternative, still available

Modmail to **r/Devvit** costs nothing and asks the same question without a
licensing negotiation. Not sent — worth trying if the ticket goes unanswered
for a few weeks.

## What happens if Reddit stays unavailable

Nothing breaks. `localLove` was rebuilt in August to read repeat-visit and
residency language out of Google review text, and that **improved** the
anti-popularity correlation from −0.092 to −0.182. The scorer is evidence-aware
and renormalises around absent sources rather than scoring them zero. Reddit is
upside, not a dependency.
