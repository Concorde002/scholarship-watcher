# Scholarship Watcher

i built this so i stop refreshing twenty tabs every morning. it watches the usual scholarship portals, drops anything that wants a fee, and emails me a short list with deadlines and event dates. it runs locally; the only account it touches is a burner instagram.

A local daily watcher for **fully funded** scholarships, fellowships, summer programs and youth summits, matched to **you**. It reads the portals that feed the big Instagram accounts, tracks a curated list of renowned pre-college programs (YYGS, RSI, PROMYS, CERN Beamline…), checks each one against your age, nationality, school year, in-person rule and budget, and emails you one list per day that you can act on: save, mark applied, hide for a week, or remove.

The scraper runs on your own machine. The optional hosted site is a Cloudflare Pages app. No subscription, no analytics.

```text
Scholarship Watcher · YYGS closes in 29 days · 3 new for you · 7 on your list · 8 Dec
```

## For you: profile-based matching

Tell it who you are once:

```bash
npm run profile     # or: npm run setup (asks this first)
```

That writes `config/profile.json` (gitignored, mode `600`). See [`config/profile.example.json`](config/profile.example.json):

```json
{
  "birthDate": "2009-09-15",
  "citizenship": ["DE"],
  "residence": "DE",
  "classOf": 2028,
  "interests": ["computer science", "ai", "physics", "debate"],
  "formats": ["in-person", "hybrid"],
  "fees": "aid-covers-full",
  "paidMinTier": 2,
  "skip": ["emergent-ventures"]
}
```

Every opportunity then gets five checks, each **pass / fail / unknown** with a plain reason:

| Check | How |
| --- | --- |
| Age | Your age **on the program's start date**, not today. "14–20 August" is a date, not an age range. "Under 30" is ignored for school programs. |
| Nationality / residence | "for young Nigerian students", "must live in Canada", "EU/EEA citizens", "developing countries", "all countries except…". Feed boilerplate ("Opportunities for Africans") is stripped first. |
| School level | High school vs undergraduate / graduate / PhD. "High school graduates" means university entrants. |
| Format | Online-only programs are dropped when `formats` excludes `online`. |
| Cost | `fully-funded`: free only. `aid-covers-full`: also renowned paid programs (tier ≤ `paidMinTier`) whose need-based aid can cover the whole cost. `any`: anything renowned. Application fees on renowned programs are shown, not hidden. |

A failed check drops the item (the email counts what was filtered and why). Unknowns go to **Maybe** (max 5). Before an aggregator post is shown, the watcher re-reads its **full page** (`VERIFY_LIMIT`, default 25) so a fee or restriction below the fold still counts.

Without a profile the watcher keeps the original generic fully-funded digest.

## Renowned programs catalog

[`config/programs.json`](config/programs.json) lists ~70 selective, in-person pre-college programs, olympiad routes and fellowships, researched from official pages. Each entry has a tier (1 = flagship), cost and aid model, age/grade rules, typical cycle and the official URL.

- Every `CATALOG_CHECK_DAYS` (default 3) the watcher re-reads each official page for the current deadline and an open/closed signal. Offer-acceptance, tuition and decision dates are ignored.
- **Too young this year?** It works out the first year you qualify and puts the program under **Plan ahead** (RSI, SSP…).
- Aggregator posts about a catalog program are merged into the catalog card.
- Add a program by appending an entry; `npm test` checks the file loads and ids are unique.

`npm run run -- --refresh-catalog` forces a re-check; `--no-catalog` skips it.

## The daily email is a tracker

The email is a running list, not a feed. Items stay until the deadline passes or you act on them.

| Section | What is in it |
| --- | --- |
| Due soon | Deadlines in the next 14 days, saved items first |
| New for you | First time you are seeing it, and you qualify |
| Your list | Still open, still yours |
| Coming up | You qualify; the next deadline is not out yet |
| Plan ahead | Too young this cycle, or the cycle just closed |
| Maybe | Nothing rules you out, but the page does not say enough |
| Applied | What you applied to |

Every card has four buttons:

- **Save** pins it to the top with deadline reminders
- **Applied** moves it to Applied
- **Later** hides it for 7 days
- **Not for me** removes it for good

They work in three places:

- **Email**: signed links to the hosted site. They open a confirm page, and nothing changes until you press the button, so link scanners can't trigger anything. The next run pulls the decision down.
- **Dashboard**: `npm run dashboard` opens the For-you page, with undo.
- **Terminal**: `npm run decide -- save yygs`, `npm run decide -- dismiss "Rick Hansen"`.

Decisions live in `data/decisions.json`; the newest decision wins.

## What it actually does

1. **Fetches** 14 web/Telegram sources plus 10 Instagram channels: RSS feeds, public Telegram previews, listing pages with no feed, and authenticated Instagram profile grids.
2. **Reads the article or caption**, not just the headline, so fee and deadline language is visible.
3. **Applies two strict questions**: is it explicitly fully funded? is there any fee?
4. **Drops** self-funded, partially funded, unfunded, expired, and fee-charging programs.
5. **Deduplicates** the same program arriving from several aggregators.
6. **Extracts the application deadline and the event/program dates** (not the other way around).
7. **Matches** everything against your profile and the renowned-program catalog (above), then builds the tracker. Without a profile, the digest groups items as apply today, closing this week, new today and still open.
8. **Emails you** via SMTP or Resend, including on days with no matches. If email is not configured yet, it writes the digest to `data/digests/` and prints it.
9. **Runs daily** through macOS `launchd` or Linux `cron`, and catches up if the computer was off, asleep or offline at the scheduled time.
10. **Shows your list in a local dashboard** at `http://127.0.0.1:8787`, with Save / Applied / Later / Not for me buttons. Source health, email status and run countdown are on `/status`.

## The filter is deliberately strict

Kept only when the page says things like *fully funded*, *fully sponsored*, *100% funded*, *all expenses paid*, or *fully covered*, **and** no application / registration / participation / program / processing fee is mentioned.

Rejected or held back:

| Signal | Result |
| --- | --- |
| Self-funded, partially funded, unfunded, pay your own way | Rejected |
| Any application / registration / participation / program fee | Rejected |
| Fee waiver available (fee still exists) | Rejected |
| "A few fully funded seats, the rest self-funded" | `review` — excluded from the email |
| Roundup / listicle ("Top 10 scholarships…") | `review` — pick one manually |
| Funding level not stated | `review` — excluded from the email |
| Deadline already passed | Expired |
| Deadline within 1 day | Apply today section |
| Deadline within 7 days | Closing this week section |

The classifier runs on keywords and a few negation rules. It is intentionally conservative: **the absence of a fee mention is treated as no fee**, which is why every email ends with a verification checklist. Always confirm on the official host domain before applying. This is a discovery tool, not a guarantee.

## Under-18 filter

The daily email can be limited to opportunities a minor can actually attend. The recommended configuration is:

```bash
ONLY_CONFERENCES=false   # all opportunity types
UNDER18_ONLY=true        # drop anything explicitly restricted to 18+
UNDER18_STRICT=true      # only explicit under-18 eligibility
SEND_EMPTY=true          # still send the daily email when nothing matches
```

What the age detector understands:

- **Under-18 eligible** — an age range that includes 17 or below (`15–17`, `16–24`), `under 18`, `teenagers`, `minors`, or `high school students`.
- **18+ only** — `18+`, `18 and older`, `at least 18`, `aged 18–40`, `24–45`.
- **Age not stated** — no age policy, or only a statement like `no age limit`.

With `UNDER18_STRICT=true`, only the first group is emailed. With `UNDER18_STRICT=false`, opportunities with no stated age limit are also included and marked `Age: Age not stated — confirm under-18 eligibility`. Set `ONLY_CONFERENCES=true` if you want to narrow the list to conferences, summits and forums only.

The dashboard has the same filter: **Audience → Under-18 eligible / Under-18 conferences**. It always shows the full store; the filter only changes what you are looking at. The email filter never deletes data.

If nothing matches, `SEND_EMPTY=true` still sends a short email confirming the watcher ran.

## Quick start

Requirements: Node.js **20+** and `git`. Optional: **Google Chrome** for the Instagram sources, and the `opencode` CLI for AI-assisted verification.

```bash
git clone https://github.com/Concorde002/scholarship-watcher.git
cd scholarship-watcher
npm install
npm run preview
npm run instagram:login   # optional, once, for the 8 Instagram channels
npm run dashboard         # starts http://127.0.0.1:8787
```

`npm run preview` fetches everything, prints the digest, writes HTML/Markdown to `data/digests/`, and changes no state. It does **not** send email.

If you run the watcher before configuring email, it prints and archives the digest but **does not advance state**, so the backlog is still there for your first real email. Set `SAVE_WITHOUT_EMAIL=true` if you want a local-only archive that advances state.

Then run the setup wizard:

```bash
npm run setup
```

It asks for:

- your profile (birth date, citizenship, country, school-leaving year, interests, in-person only, what a program may cost), then shows how many renowned programs you qualify for,
- the email address that should receive the digest,
- Gmail SMTP (recommended), another SMTP server, Resend, or local-only mode,
- the daily run time,
- whether to enable optional AI verification,
- whether to install the schedule and send a test email.

Everything is stored in `.env` with mode `600`. The file is gitignored.

### Gmail

Gmail requires an **App Password**, not your normal password:

1. Turn on 2-Step Verification.
2. Open <https://myaccount.google.com/apppasswords>.
3. Create an app password for "Mail".
4. Paste it into `npm run setup` (input is hidden).

## Instagram (optional, one-time login)

Instagram now requires a logged-in session to read profile pages. Log in once with a burner account:

```bash
npm run instagram:login
```

- Opens a real Chrome window. Enter the password, then the WhatsApp/email code if 2FA is enabled. Tick **“Trust this device”** so daily runs skip 2FA.
- The command waits up to five minutes for you to finish the code or a security challenge, then verifies the session against a live profile.
- Only the browser session is stored, under `data/instagram/` (mode `700`, gitignored). The password is never written to disk or committed.
- Daily runs reuse that session headlessly. It reads the 12 most recent posts per handle, one profile at a time, with a 2–4 second delay.
- Captions are parsed for funding, fees, deadlines and application links. Short links such as `opd.to` and Instagram’s link-in-bio redirects are resolved.
- Check or repair the session anytime:

```bash
npm run instagram:status
npm run instagram:login
```

- Requires **Google Chrome**. Set `IG_HEADED=1` to watch the daily browser.
- Personal use only. Automated access can get an account rate-limited or challenged, which is why a burner is recommended.

Handles watched: `@yopportunities`, `@opportunities_corners`, `@opportunitydesk`, `@scholarshipscorner`, `@opportunitiescircleofficial`, `@oya_opportunity`, `@fellowships.guide`, `@glornoscholarships`, `@opportunitiesforafricans`, `@afterschoolafrica`.

Two handles from the original directory (`@opportunitiescircle`, `@oyaopportunities`) return “page isn’t available”. The live handles are pulled from the parent websites and used above.

## Local dashboard

```bash
npm run dashboard
```

Then open <http://127.0.0.1:8787>. It binds to `127.0.0.1` only.

With a profile, `/` is the **For you** page: the same sections as the email, a search box, jump chips, and Save / Applied / Later / Not for me on every card, with an undo toast. It refreshes every minute. Button presses only accept same-origin JSON requests.

`/status` is the full store and watcher health:

- every open opportunity with a live deadline countdown
- event/program dates (`When:`), separate from the application deadline
- search, source, audience (under-18), deadline and sort filters
- watcher health: last run, duration, next-run countdown, email delivery, Instagram session
- every source shown as **live**, **failed**, **skipped** or **disabled**, with item counts, timing and the actual error
- a link to the latest digest

The server reads `data/opportunities.json` and `data/status.json` on every request, so it updates after each run. Change the port with:

```bash
DASHBOARD_PORT=8788 npm run dashboard
```

`npm run dashboard -- --open` opens the browser automatically. There is no auth because it only listens on localhost.

## Hosted watchlist (Cloudflare Pages)

**Live:** <https://scholarship-by0.pages.dev>

`scholarship.pages.dev` was already taken by another Cloudflare account, so Cloudflare assigned the `-by0` subdomain to this project. A custom domain can replace it later.

What is there:

- private access code + email login
- hard cap of **10 people**
- saved watchlist stored in D1, not browser localStorage
- rate limits on login, opportunities, watchlist changes, subscriptions and imports
- email-list signup (the subscriber list is stored in D1)
- signed HttpOnly session cookie, 30 days
- all opportunity data behind the auth API; the static files contain no data

The access code is not in this repo. Set/rotate it with:

```bash
cd cloud
npx wrangler pages secret put SITE_ACCESS_CODE --project-name scholarship
```

The local watcher publishes into the site after a successful run when `PUBLISH_CLOUD=true` is set in `.env`:

```bash
npm run run            # fetch, email, save state, publish
npm run publish:cloud  # publish the current store without a run
```

The mailing list can receive the latest delivered digest:

```bash
npm run mail:list -- --dry-run
npm run mail:list
```

Set `MAIL_SUBSCRIBERS=true` in `.env` to send that digest to hosted subscribers automatically after each successful run. The owner address is skipped. A **personal** digest (one built from your profile) is never sent to subscribers unless you also set `MAIL_SUBSCRIBERS_PERSONAL=true`: it is matched to your age and nationality, and it carries your action links.

### Email action links

The buttons in the email point at `CLOUD_URL/a?t=…`. Each token is HMAC-signed with a key derived from `CLOUD_ADMIN_SECRET`, names one item and one action, and expires after 120 days. Opening it shows a confirm page; only the POST from that page records the decision (rate-limited to 60 per hour per IP). The local watcher pulls decisions from `/api/admin/decisions` at the start of each run.

If `CLOUD_URL` or `CLOUD_ADMIN_SECRET` is not set, the email simply has no buttons; use the dashboard or `npm run decide`.

### Architecture and limits

- `cloud/public` — Pages frontend
- `cloud/functions` — Pages Functions API
- Cloudflare D1 — users, sessions' watchlists, subscribers, opportunities, rate limits
- local watcher — RSS/Telegram/HTML/Instagram + opencode AI + SMTP
- `npm run publish:cloud` — authenticated import into D1

**`opencode` does not run on Cloudflare Pages.** Pages Functions have no shell, no long-running process, no Chrome and no Playwright. The AI/Instagram/SMTP work stays on the machine running the watcher. If that machine is asleep, the hosted site keeps serving the last published data but does not refresh.

For fully cloud-side scraping, use a always-on Node host (VPS, Fly.io, Render, Railway) where Playwright and `opencode` can run, then publish to Pages. Cloudflare Workers cron can do RSS/Telegram/HTML, but not Playwright or the `opencode` CLI; that would need an HTTP model API instead.

Deploy cloud changes with:

```bash
cd cloud
npx wrangler pages deploy public --project-name scholarship
```

Apply D1 migrations (in order, once each) with:

```bash
npx wrangler d1 execute scholarship-watchlist --remote --file cloud/migrations/0001_init.sql
npx wrangler d1 execute scholarship-watchlist --remote --file cloud/migrations/0002_audience.sql
npx wrangler d1 execute scholarship-watchlist --remote --file cloud/migrations/0003_decisions.sql
```

`0003_decisions.sql` adds the table behind the email action links.

Export the mailing list (admin secret comes from `.env` or Cloudflare):

```bash
curl -H "x-admin-secret: $CLOUD_ADMIN_SECRET" \
  https://scholarship-by0.pages.dev/api/admin/subscribers
```

## Daily schedule

```bash
npm run schedule -- --time 08:00     # install / update
npm run schedule -- --status         # is it installed?
npm run schedule -- --remove         # remove it
```

- **macOS:** writes `~/Library/LaunchAgents/com.scholarshipwatcher.daily.plist` and loads it with `launchctl`. Runs in your GUI session, so Keychain/network access works.
- **Linux:** adds a marked line to your user crontab.
- **Windows:** use Task Scheduler with `node C:\path\to\scholarship-watcher\src\index.js run`.

**You get one digest a day, even on a laptop.** The job wakes every hour (and at login) and runs `run --if-due`, which only does the work when no digest has gone out since the scheduled time. So:

- On time: at 08:00 the digest is due and goes out; the hourly checks after it do nothing until tomorrow's 08:00.
- Asleep: launchd runs the missed check as soon as the Mac wakes.
- Off or offline: the next hourly check (or your next login) sends it. A failed send retries every hour, and the state is not advanced until it succeeds.

The time of the last successful send is kept in `data/last-digest.json`. The computer has to be on at some point in the day; nothing runs while it is off.

Logs:

```text
data/logs/launchd.out.log
data/logs/launchd.err.log
```

Send a digest now, without waiting for the schedule:

```bash
npm run run
```

## Commands

| Command | What it does |
| --- | --- |
| `npm run run` | Real run: fetch, filter, email, save state |
| `npm run preview` | Dry run, no email, no state, prints digest |
| `npm run setup` | Guided setup: profile, email, schedule |
| `npm run profile` | Update your profile and see what it unlocks |
| `npm run decide -- save yygs` | Save / applied / snooze / dismiss / undo an item by id or title |
| `npm run instagram:login` | One-time Instagram login (burner recommended) |
| `npm run instagram:status` | Verify the saved Instagram session |
| `npm run dashboard` | For-you page on `http://127.0.0.1:8787` (`/status` for watcher health) |
| `npm run publish:cloud` | Push the current store to the hosted watchlist |
| `npm run mail:list -- --dry-run` | Preview sending the latest digest to subscribers |
| `npm run check-sources` | Test every enabled source and show item counts |
| `npm run test-email` | Send a delivery test |
| `npm run schedule -- --time 07:30` | Install or update the daily job |
| `npm test` | Unit tests for the filter, matching, catalog, tracker, feeds and digest |

Useful flags:

```bash
node src/index.js run --dry-run          # same as npm run preview
node src/index.js run --no-save          # send, but do not mark items as seen
node src/index.js run --limit 20         # only process the 20 newest unseen posts
node src/index.js run --llm              # enable AI verification for this run
node src/index.js run --verbose          # per-source and per-item detail
node src/index.js run --refresh-catalog  # re-read every catalog program's official page
node src/index.js run --no-catalog       # skip the catalog page checks
node src/index.js run --if-due           # only if today's digest has not gone out (used by the schedule)
```

## Sources

| Source | Type | Notes |
| --- | --- | --- |
| Opportunities Corners | RSS | Aggregator |
| Opportunity Desk | RSS | Aggregator |
| Scholarships Corner | RSS | Aggregator |
| Opportunities Circle | RSS | Aggregator |
| OYA Opportunities | RSS | Aggregator |
| Scholars4Dev | RSS | Academic scholarships |
| Opportunities for Africans | RSS | Aggregator |
| One Young World | HTML | Official scholarship page |
| Lindau Nobel Laureate Meetings | RSS | Official |
| MCW Global | RSS | Official fellowship |
| Scholarships Corner | Telegram | Public channel preview, `@scholarshipscorner` |
| Opportunities Corners | Telegram | Public channel preview, `@opcorners` |
| Opportunities Circle | Telegram | Public channel preview, `@opportunitiescircleofficial` |
| Scholarship Region | Telegram | Public channel preview, `@scholarshipregion` |
| Youth Opportunities | Instagram | Authenticated profile grid |
| Opportunities Corners | Instagram | Authenticated profile grid |
| Opportunity Desk | Instagram | Authenticated profile grid |
| Scholarships Corner | Instagram | Authenticated profile grid |
| Opportunities Circle | Instagram | Authenticated profile grid |
| OYA Opportunities | Instagram | Authenticated profile grid |
| Fellowships Guide | Instagram | Authenticated profile grid |
| Glorno Scholarships | Instagram | Authenticated profile grid |
| Opportunities for Africans | Instagram | Authenticated profile grid |
| After School Africa | Instagram | Authenticated profile grid |

**Instagram mode needs the one-time login above.** It reads the public profile grid of the burner account’s session, not the private inbox or DMs. Public Telegram previews (`t.me/s/<channel>`) require **no Telegram account**: the watcher reads the public preview pages every run. Two handles from the original directory were dead and were replaced with the handles published on the parent websites.

Some sources are present in `config/sources.json` but disabled with a note:

- **ProFellow** — Cloudflare returns HTTP 403 to non-browser clients.
- **ARMACAD** — no feed, public homepage currently lists stale calls.
- **For9a** — Arabic-language feed; the English classifier would drop most items.
- **EURAXESS** — no public RSS; search page is JavaScript-rendered.
- **Youth Opportunities · website** — the HTML conference/scholarship pages sit behind Cloudflare and usually time out from Node. The `@yopportunities` Instagram source is enabled and covers the same posts.
- **Youth Opportunities · Telegram** — `youthop.com` does not link an official Telegram channel, and `@youthopportunities` is an unrelated Yemeni channel, so it is disabled instead of parsing the wrong feed.
- **Falling Walls, HPAIR, World Youth Forum, Hansen Leadership Institute** — no reliable opportunities feed, so they are covered indirectly through the aggregators. Their official pages remain on the digest's permanent watchlist for empty days.

Youth Opportunities times out from some networks (the site sits behind Cloudflare). The watcher logs the failure, keeps going, and returns results on later runs.

## Configuration

### `config/sources.json`

```json
{
  "id": "my-source",
  "name": "My Source",
  "type": "rss",
  "url": "https://example.com/feed",
  "enabled": true
}
```

Types:

- `rss` — RSS 2.0 or Atom feed.
- `telegram` — public channel preview; set `channel` to the handle.
- `html` — listing page; set `linkPattern` (regex on the URL) and optionally `excludePattern`, `titleMin`, `maxItems`.
- `instagram` — authenticated profile grid; set `handle` and optionally `maxItems` (default 12). Requires `npm run instagram:login`.

Set `"enabled": false` to keep a source documented without fetching it. `npm run check-sources` shows every enabled source plus a reminder for disabled ones.

### `.env`

| Variable | Default | Purpose |
| --- | --- | --- |
| `DIGEST_TO` | — | Destination email |
| `MAIL_FROM` | `SMTP_USER` | From header |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` | — / `465` / `true` | SMTP server |
| `SMTP_USER` / `SMTP_PASS` | — | SMTP credentials |
| `RESEND_API_KEY` | — | Use Resend instead of SMTP |
| `SCHEDULE_TIME` | `08:00` | Daily digest time used by `npm run schedule` and `run --if-due` |
| `SEND_EMPTY` | `true` | Send a short digest even when nothing matched |
| `SAVE_WITHOUT_EMAIL` | `false` | Advance state when no email is configured (local-only mode) |
| `MAX_AGE_DAYS` | `60` | Ignore feed items older than this |
| `ENRICH_LIMIT` | `30` | How many article pages to read per run |
| `ONLY_CONFERENCES` | `false` | Email only conferences, summits and forums |
| `UNDER18_ONLY` | `false` | Drop items explicitly restricted to 18+ |
| `UNDER18_STRICT` | `false` | With the above, also drop items with no stated age limit |
| `USE_LLM` | `false` | Optional opencode AI verification |
| `OPENCODE_MODEL` | CLI default | e.g. `opencode/deepseek-v4.1-flash-free` (free). List models with `opencode models` |
| `OPENCODE_BIN` | `opencode` | Path to the CLI |
| `LLM_LIMIT` | `24` | Max candidates sent to the model |
| `IG_HEADED` | unset | Set to `1` to watch the Instagram browser during a run |
| `DASHBOARD_PORT` | `8787` | Local dashboard port |
| `CLOUD_URL` | — | Hosted Pages URL |
| `CLOUD_ADMIN_SECRET` | — | Admin secret for `publish:cloud` and subscriber export |
| `PUBLISH_CLOUD` | `false` | Publish after each successful run |
| `MAIL_SUBSCRIBERS` | `false` | Send the latest digest to hosted subscribers after each run (owner skipped) |
| `MAIL_SUBSCRIBERS_PERSONAL` | `false` | Also send a profile-based digest to subscribers (normally withheld) |
| `PROFILE_FILE` | `config/profile.json` | Where your profile lives |
| `CATALOG_CHECK_DAYS` | `3` | How often each catalog program's official page is re-read |
| `VERIFY_LIMIT` | `25` | Full pages re-read per run before an aggregator item is shown |

If email sending fails, the run exits non-zero and **does not advance state**, so yesterday's opportunities are retried on the next run instead of being silently lost.

## Optional AI verification

The keyword filter is the default because it is fast, free and offline. If you already use the [opencode CLI](https://opencode.ai), you can let its model double-check borderline items and extract deadlines:

```bash
USE_LLM=true
OPENCODE_MODEL=opencode/deepseek-v4.1-flash-free   # free on opencode; any provider/model works
```

```bash
node src/index.js run --llm --verbose
```

How it behaves:

- Sends at most `LLM_LIMIT` candidates in batches of six.
- The prompt requires a JSON verdict: fully funded (boolean), application fee (boolean), deadline, event dates, location, category, under-18 eligibility, min/max age, program start date, format (online / in-person / hybrid), eligible and excluded countries, education levels, renown, confidence, reason.
- In profile mode only items that could plausibly fit you are sent to the model.
- A valid verdict overrides the keyword verdict.
- If the CLI is missing, unauthenticated, times out, or returns junk, the watcher logs a warning and keeps the keyword results. A model failure never breaks the daily email.
- This uses your model credits and can add a few minutes per run.

## Tests

```bash
npm test
```

Covers the fee/negation rules, mixed-funding bait-and-switch, deadline formats, rolling deadlines, past deadlines, event vs deadline extraction, RSS/Atom/Telegram parsing, Instagram caption/title/link extraction, cross-source deduplication, title cleanup, HTML escaping and digest sections, plus:

- nationality/residence detection (demonyms, "must live in", EU/EEA, developing countries, boilerplate)
- age bounds vs event dates, online/in-person detection, school-level detection
- the real false positives this replaced (a Canada-only summit, a PhD fellowship, a Nigeria-only scholarship, an online contest)
- catalog verdicts (eligible / later / ineligible), deadline extraction that skips tuition dates
- tracker sections across days, save/applied/snooze/dismiss/undo
- signed links verified by both the Node signer and the Cloudflare verifier, including forged and expired tokens

## Project layout

```text
config/sources.json     the watched portals
config/programs.json    curated renowned programs (tier, cost, aid, age/grade rules)
config/profile.json     your profile (gitignored; see profile.example.json)
src/index.js            CLI + pipeline
src/dashboard.js        local HTTP dashboard + JSON API
src/status.js           run/source health written to data/status.json
src/fetch-sources.js    RSS / Atom / Telegram / HTML / Instagram fetching
src/instagram.js        authenticated Instagram profile-grid scraper + login
src/analyze.js          fully-funded + no-fee + deadline rules
src/eligibility.js      age, format and school-level extraction
src/geo.js              countries, regions, nationality/residence rules
src/profile.js          profile loading, age on a date, class year
src/match.js            per-item checks and verdicts
src/catalog.js          catalog evaluation + official-page deadline checks
src/decisions.js        save/applied/snooze/dismiss store + signed links
src/personal-digest.js  the tracker email (text + HTML)
src/llm.js              optional opencode CLI verification
src/store.js            seen/store state in data/
src/digest.js           Markdown + responsive HTML email
src/mailer.js           SMTP + Resend delivery
src/schedule.js         launchd / cron installer
src/setup.js            interactive wizard (profile, email, schedule)
public/                 local dashboard HTML/CSS/JS (no build step)
cloud/                  Cloudflare Pages frontend, Functions API, D1 migration
scripts/                cloud publish + mailing-list helpers
test/                   node:test suites
data/                   generated state, digests, logs and Instagram session (gitignored)
```

The Instagram browser profile is at `data/instagram/profile/`. It contains session cookies, so treat it like a password and never commit it.

## Troubleshooting

**No email, only local files.** Run `npm run setup` again or check `DIGEST_TO`, `MAIL_FROM`, and SMTP/Resend values. `npm run test-email` gives the exact error.

**Gmail "Username and Password not accepted".** Use an App Password and make sure 2-Step Verification is on.

**Instagram sources are skipped.** There is no saved session. Run `npm run instagram:login` once. If it was already saved, the session expired: `npm run instagram:status`, then log in again.

**Instagram asks for a code.** The login command opens Chrome and waits up to five minutes. Enter the WhatsApp/email code there and tick “Trust this device”. You can also pass a fresh code: `IG_2FA_CODE=123456 npm run instagram:login`.

**An Instagram handle stops working.** The account was renamed, made private, or deleted. Update `handle` in `config/sources.json` or disable that source.

**Chrome is not found.** Install Google Chrome. The Instagram fetcher uses your installed Chrome through Playwright, so no extra browser download is needed.

**A source is red in `npm run check-sources`.** That source is blocking the request (Cloudflare, timeout, changed markup). The rest of the run continues. Fix the feed/URL or disable the source.

**The scheduled job does not run.** Check `launchctl print gui/$(id -u)/com.scholarshipwatcher.daily` and the logs under `data/logs/`: every hourly check logs either `digest due` or `digest already sent`. Reinstall with `npm run schedule -- --time 08:00`.

**Too many items.** Tighten `MAX_AGE_DAYS`, or disable Telegram/Instagram sources in `config/sources.json`. The digest only shows 20 new items per day.

**A program I qualify for was filtered out.** The email says how many items were filtered out and why (nationality, age, level, online, cost). Run `npm run preview -- --verbose`, or open the dashboard's `/status` page and search for it. If the page states the rule in an unusual way, open an issue with the text. For a catalog program, check `programs.json` (age range, grade offsets, countries).

**Something I don't want keeps showing up.** Press **Not for me** (email, dashboard) or `npm run decide -- dismiss "<part of the title>"`. For a catalog program you never want, add its id to `skip` in your profile.

**Email buttons lead to a 404 or an error page.** Apply `cloud/migrations/0003_decisions.sql` and deploy the site (see Hosted watchlist).

**The digest is empty.** That is a valid result, especially with `UNDER18_STRICT=true`. With `SEND_EMPTY=true` you still get a short email confirming the watcher ran.

## Privacy

- Everything runs locally.
- `.env` and `config/profile.json` are gitignored and written with mode `600`. Your birth date and nationality never leave your machine: matching happens locally, and only item ids, actions and titles go into email links.
- The Instagram browser session lives in `data/instagram/` (mode `700`, gitignored). The password is never stored; only the session cookies are. Use a burner account.
- No analytics, no telemetry, no third-party database.
- Emails go through the SMTP/Resend account you configure.
- Opportunity links point to third-party sites; verify the host before entering personal data.

## License

[MIT](LICENSE) © 2026 Concorde002

Built for personal use. No warranty that a program is genuinely fully funded, fee-free, or still open — always verify on the official page.
