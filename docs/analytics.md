# Analytics

Kleym can send product counts to PostHog. It is **off by default**: nothing is
sent until a key is configured.

## What is sent

| Event | When | Properties |
|---|---|---|
| `$pageview` | An organizer page opens | page route, such as `/campaigns/[id]` |
| `send_prizes_step` | A Send prizes step is reached | step 1 to 4 |
| `campaign_created`, `links_saved`, `campaign_paid`, `campaign_partly_paid`, `campaign_turned_off`, `link_turned_off`, `money_taken_back` | The server records it | claim policy, amount band, asset, people count, network |
| `claim_started`, `claim_succeeded`, `claim_failed` | The server handles a claim | claim policy, asset, network; a reason when it fails |
| `$pageview`, `app_link_clicked` | On the landing site | none |

A split prize counts `claim_succeeded` once per claim round, not once per part.
A refusal because the next part has not unlocked yet is not `claim_failed`: nothing
was built and the same link works later.

`src/lib/analytics/events.ts` is the allow-list. An event that does not match it
exactly is not sent.

## What is never sent

Claim links, keys, claim codes, wallet addresses, emails, usernames, team names,
campaign names, IDs, exact amounts, or the code of a custom asset (it is `other`).

- Organizers appear as an HMAC of their user and team IDs, keyed by `ANALYTICS_SALT`.
- Each claim event has its own random ID, so events do not share an ID that joins them to a recipient or to each other.
  They do carry a time, and claims are public on the Stellar ledger. When there are few claims, someone with access to
  the PostHog project could match an event to a ledger transaction by its time. The same is true of campaign events.
- `/claim`, `/login`, `/invite` and admin pages send nothing from the browser. Claims are counted on the server.
- No PostHog script is loaded, nothing is stored in the browser, and visitor IP addresses are not passed on.
  Organizer pages talk to `/api/ingest` and the landing site to its own `/ingest`; the server builds each event.

## Turn it on

1. Create a PostHog project and copy its project API key (`phc_…`).
2. In Railway, set on **web** and **worker**: `POSTHOG_KEY` and `ANALYTICS_SALT`
   (32 or more random characters, the same value on both). On **landing**: `POSTHOG_KEY` only.
3. For an EU project, also set `POSTHOG_HOST=https://eu.i.posthog.com` on all three.
4. Redeploy, open the organizer app, and look for `$pageview` in PostHog's Activity view.

To turn it off, remove `POSTHOG_KEY`. A wrong value leaves analytics off with a
warning in the log; it never stops Kleym.

## Reading the numbers

- Claim events count attempts: a recipient who retries counts again. Wrong claim codes
  and email codes are refused before a claim starts, so they are not counted.
- Campaign events belong to the person who created the campaign, whoever acted.
- The landing site counts page loads, not people. Reloading counts again.
- Events are sent once and not retried, so a PostHog outage leaves a gap.
