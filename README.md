# yondr-ops

Monitoring, alerts, backups and the auto-fix log for Yondr's `overyondrdev.com` estate. One Cloudflare Worker,
`yondr-ops`, on **https://ops.overyondrdev.com**.

- **Watches** every site every 5 minutes as a signed-out visitor (is it up? does it still ask for the Yondr sign-in?),
  checks that `overyondr.com` is still Squarespace, and reads Cloudflare: failed deploys, the Access Bypass app,
  Workers/D1/KV/R2 that appeared or disappeared, and usage against the account's Workers plan (Free: daily limits;
  Paid: the monthly included amounts).
- **Alerts** the right people by email and Slack, only when something changes (plus an hourly reminder while a critical
  problem lasts), with a plain explanation and a link to the dashboard. Admins add people and choose what each gets.
- **Backs up** every D1 database to R2 every night (03:17 UTC), with retention rules and a restore procedure.
- **Runs the auto-fix engine**: triages every feedback item (only objective bugs are fixed automatically), opens a
  GitHub issue that the repository's Claude Code workflow fixes in a pull request, verifies the deploy and reverts
  automatically if anything breaks. Every step is logged, with a one-click **Revert** (section "Auto-fix").

- **Admin dashboard** (v2): Overview of everything, an **Issues** tracker (opened automatically for incidents, failed
  deploys and auto-fixes), **Errors** (server and browser), **Deploys** with a 15-minute deploy watch and owners-only
  one-click **rollback**, a monthly **restore drill** of every backup, a **key-expiry calendar**, the quarterly **access
  review**, a Cloudflare **Access seat** watch, and **People & permissions** across the tools.
- **Status page** for all staff: `/status` (any signed-in `@overyondr.com` person): is each site working, uptime over 7
  and 30 days, incidents in plain words.

Only **admins of the feedback tool** can use the dashboard (one admin list for Yondr tools, see "Who can use it");
every signed-in Yondr person can read the status page.

Platform rules (sign-in, hosts, deploy lessons) live in `Overyondrdev/overyondr-website-v1` → `docs/PLATFORM.md` and
`docs/OPERATIONS.md`. Read them before changing sign-in, hosts or deploys.

## Where things live

| Path | What |
| --- | --- |
| `src/checks.js` | **What is watched**: the signed-out gate checks (one line per site), expected Cloudflare inventory, usage limits, allowed repos |
| `src/evaluate.js` | Pure rules: what counts as fine / down / exposed / changed for one HTTP answer |
| `src/cloudflare.js` | Cloudflare API checks (builds, Access, inventory, GraphQL usage) |
| `src/state.js` | State machine: alert on change, resolved alerts, critical reminders, mutes, incident log |
| `src/monitor.js` | The 5-minute run |
| `src/alerts.js` | Alert types, routing (severity, quiet hours, owners), message text, Slack, alert log |
| `src/email.js` | Email transports: Resend (standard) or Cloudflare Email Service |
| `src/digest.js` | Daily digest and weekly backup summary |
| `src/directory.js` | People directory (yondr-auth's KV, **read only**): the `directory:sync` check, the digest line, the Overview line |
| `src/backups.js` | Nightly D1 → R2 backups and retention |
| `src/triage.js`, `src/classify.js` | Auto-fix triage (the owner's rules), Workers AI objective/subjective classifier, the GitHub issue |
| `src/verify.js` | Auto-fix watch: pull-request backstop, deploy + site verification, automatic revert |
| `src/autofix.js`, `src/github.js` | Auto-fix log, ingest, one-click revert via the GitHub API |
| `src/approval.js` | Owner approval of each fix: Approve and publish (auto-merge) / Reject, reminders, the awaiting backstop |
| `src/budget.js` | Auto-fix spending: cost per run, monthly budget, forecast, warnings, pause at 90 %, owner approvals |
| `src/ingest.js` | Server-to-server endpoints with the `X-Ops-Token` header |
| `src/overview.js`, `src/cfcache.js` | The Overview (one call), Cloudflare answers cached 5 minutes in `cf_cache` |
| `src/issues.js` | Issues tracker: automatic issues, assignment and critical alerts, from feedback items |
| `src/status.js` | Staff status page and uptime history (`check_history`) |
| `src/errors.js` | Server errors per Worker (`errors:<worker>`: 5xx responses from Workers Observability + failed invocations), browser errors (`client_errors`) |
| `src/deep.js` | Deep health checks: each portal's database answers (`deep:*`, `db:*`) |
| `src/deploys.js` | Deployments per Worker, deploy watch, one-click rollback |
| `src/drill.js` | Monthly restore drill into the scratch database `DRILL_DB` (the only place anything is dropped) |
| `src/keys.js` | Key-expiry calendar and `key_expiring` alerts (never key values) |
| `src/people.js`, `src/review.js` | Directory and roles across tools, feedback/ops role changes via the feedback tool; quarterly access review |
| `src/roles.js` | **People & roles** (owners): every portal's roles, read and changed through each portal's own `/api/ops/roles` |
| `src/daily.js` | The daily jobs on the backup cron (ideas roll-up on Mondays, drill, keys, access review, usage snapshot, retention) |
| `src/usage.js` | **Usage** page: counts and durations per portal, read-only from each tool's database, one snapshot a day (`usage_snapshots`) |
| `src/ideas.js` | Weekly **ideas** roll-up (Workers AI themes per portal, `idea_rollups` / `idea_themes`), Approve — build it → issue |
| `src/api.js` | Dashboard API (admins) |
| `src/index.js` | Routing, sign-in gate, static files, cron dispatch |
| `src/auth.js` | Who is signed in (Yondr session; `DEV_EMAIL` locally) and their role (feedback tool's `admins` table) |
| `src/readonly.js` | Read-only wrapper for other tools' databases |
| `src/schema.js` | D1 schema of `yondr-ops`, applied automatically; additive changes only |
| `src/resilience.js` | Brief retries for essential reads on the request path (`retryRead`) |
| `src/yondr-session.js` | **Unchanged copy** of `overyondr-website-v1/auth/src/session.js` (CI compares) |
| `src/yondr-fonts.js`, `public/yondr-type.css` | **Unchanged copies** of `overyondr-website-v1/scripts/shared/fonts.js` and `yondr-type.css` (CI compares): the brand fonts at `/fonts/*` (Security model) |
| `public/` | Dashboard (`index.html`, `app.js`, `app.css`) and brand files; bundled into the Worker by `scripts/build-static.mjs` |
| `scripts/check.mjs` | Repo rules: syntax, Wrangler safety, read-only foreign DBs, no personal emails or secrets |
| `test/` | `node --test`; `test/helpers.js` stands in for D1 with `node:sqlite`, R2 and the email binding |

## Who can use it

Every page and API needs the **Yondr Google sign-in** (`yondr_session` cookie, checked on every request; signed-out
pages redirect to `auth.overyondrdev.com/login`, the API answers 401). On top of that, only people in the feedback
tool's admin list get in: ops reads `SELECT role FROM admins WHERE email = ?` from D1 `yondr-feedback` (binding
`FEEDBACK_DB`, only ever read). Roles:

- **admin**: everything in the dashboard except Settings and personal-data backup downloads.
- **owner**: also changes Settings (kill switches, retention, transport, auto-fix budget), approves more auto-fix
  spend, and downloads Christmas-cards backups.
  Owners always get "site down" and "site exposed" alerts.

Add or remove admins in **People & permissions** here or in **feedback.overyondrdev.com/admin → People**: both change
the same list (ops goes through the feedback tool's own API). There is no second list.

- **staff** (any signed-in `@overyondr.com` person who is not an admin): only the **Status** page (`/status`,
  `GET /api/status/public`). Everything else answers 403.
- **Owners only**: **People & roles** (every portal's roles), Settings, approving auto-fix spend, **Roll back**, **Run restore drill now**, removing keys from the
  calendar, opening an access review by hand, making someone owner (the feedback tool enforces that), PII backup
  downloads.

## What is checked

Every 5 minutes (cron `*/5 * * * *`), as a signed-out visitor, without following redirects:

| Check | Fine when | Otherwise |
| --- | --- | --- |
| `overyondrdev.com`, `www.`, `v1.`, `v2.`, `v3.`, `ads.`, `assets.`, `requests.`, `staging-requests.`, `staging-ads.`, `staging-assets.`, `staging-tasks.` and `staging-feedback./admin` (the Marketing Requests, Ad library, Asset Library, Yondr Tasks and Feedback tool staging twins), `feedback./admin`, `ops.` (this dashboard, `gate:ops`) | 302 to `https://auth.overyondrdev.com/login?…` | 200 = **site exposed** (critical); 5xx/timeout = **site down** (critical, after one retry); Access login = warning (costs seats); anything else = site down (high) |
| `schedule.` and `staging-schedule.` (the Brand Schedule and its staging twin: `gate:schedule`, `gate:staging-schedule`) | 302 to its own `/signin?return=…` page (Google for Yondr staff, an email box for its guests) | 200 = **site exposed** (critical); anything else = site down (high) |
| `schedule.overyondrdev.com/api/schedule` (`gate:schedule-api`) | 401 | 200 = **site exposed** (critical) |
| `builder.` (the Yondr Deck Builder, `gate:builder`) and `builder.overyondrdev.com/api/me` (`gate:builder-api`) | 302 to the sign-in / 401 | 200 = **site exposed** (critical) |
| `cards.`, `staging-cards.` (the Christmas cards staging twin) | redirect to its own `/auth` | same |
| `auth.overyondrdev.com/login` | 200 | site down |
| `feedback./widget.js` | 200 | site down |
| `feedback./api/me` | 401 | 200 = site exposed |
| `auth./api/people` (the people directory, `gate:auth-directory`) | 401 | 200 = site exposed (names and emails to the public) |
| `overyondr.com` | 301 to `www.overyondr.com`, served by Squarespace | warning "overyondr.com has changed" (nothing may change it before the cutover) |

Hourly, without a token: **`directory:sync`**, the people directory of the sign-in Worker (KV `yondr-directory`,
synced from the Yondr Team Contact List 4 times a day; overyondr-website-v1 `auth/README.md` "People directory").
Its status endpoint needs a signed-in session, so ops reads the key `directory:meta` through the read-only binding
`DIRECTORY` instead (`src/directory.js`; `npm run check` fails on any write to it).

| State | Result |
| --- | --- |
| Never synced, or the error says "Not set up" | "not checked" (unknown): "Directory not set up yet (service account key missing)." No alert |
| Last sync OK, last successful sync ≤ 13 hours ago | fine: "103 people, last updated … via …" |
| Last sync failed (`ok: false`) | configuration changed (warning) with the error text |
| Update held back (`guard: true`: it would have removed more than 20 % of people at once) | configuration changed (warning): "People directory update held back" |
| Last successful sync > 13 hours ago | configuration changed (warning): "People directory is out of date" |

Every message says **which source fed the directory last** (`directory:meta.source`): *the service account*
(yondr-auth's own sync with `DIRECTORY_SA_KEY`) or *the owner's Google connection (scheduled Claude task)*, e.g.
"106 people, last updated … via the service account". When the service account tried and failed while the list still
comes from the owner's connection (`last_attempt_source` ≠ `source`), the failure says so. The Overview's
`directory` has `source` and `source_label`; the daily digest line ends "…, via the service account.".

Once yondr-auth reports it (`directory:meta.with_team`, `teams`: counts from the sheet's optional **Team** column), the
check, the Overview line and the digest say how many people have a team set: "106 people (40 with a team), updated …".
The Overview's `directory` has `with_team` and `teams` (`null` until reported). Counts only, never names.

With the `CF_API_TOKEN` secret (without it these show "not checked" and never alert):

| Check | How often | Alert |
| --- | --- | --- |
| `errors:<worker>` for every Worker in `WORKERS` (`src/checks.js`): **server errors** in the last 15 minutes = responses with a 5xx status (Workers Observability, handled 500s included) or failed invocations (GraphQL `workersInvocationsAdaptive`), whichever is more; requests from the GraphQL dataset (README "Errors") | 5 min | `error_rate` when **≥ 2 server errors in 15 minutes whatever the traffic**, or **a new one in each of two runs in a row**, or **> 2 % with ≥ 20 requests**; **high** when > 10 % of requests fail, else warning. Staging Workers: shown, never sent |
| `cf:access-seats`: Zero Trust users with an Access seat (`GET /accounts/<id>/access/users`) | daily | any seat in use = `access_seats_used` (warning). Without the "Access: Users Read" permission: "not checked" |


| Check | How often | Alert |
| --- | --- | --- |
| Latest Workers Builds deploy of `main` for `overyondr-website-v1`, `overyondr-website-v2`, `overyondr-website-v3`, `yondr-ad-portal`, `yondr-christmas-cards` (PR preview builds ignored) | 5 min | failed = **deploy failed** (high) |
| Access app **"Yondr sites (Google sign-in)"** lists every gated host (incl. `ops.`) and has a Bypass policy; **no** Access app on overyondrdev.com (the `*.overyondrdev.com` catch-all included) has a non-Bypass policy (owner: no Access seats, ever) | hourly | missing host = configuration changed (warning); a seat-costing policy = configuration changed (**high**) |
| Workers, D1, KV, R2 vs `EXPECTED_INVENTORY` (= OPERATIONS.md §1) | hourly | new or missing = configuration changed (warning) |
| Usage against the plan (below, "Usage checks"). **Workers Free**: today's usage (UTC): Workers requests (100k), D1 rows read (5M) / written (100k), Workers AI neurons (10k). **Workers Paid**: this month's (UTC calendar month so far): Workers requests (10M), D1 rows read (25B) / written (50M); D1 storage now (5 GB); Workers AI neurons today (10k free) | hourly | ≥ 70 % warning, ≥ 90 % high |

### Usage checks

`cf:usage:*` (`USAGE` in `src/checks.js`, `src/cloudflare.js`) compare usage with the account's **Workers plan**:

- **Which plan**: the owner setting **Cloudflare Workers plan** (`cloudflare_plan`: `auto` (default) | `free` | `paid`).
  `auto` reads `GET /accounts/{id}/workers/account-settings` (`default_usage_model`; `standard` or `unbound` = Workers
  Paid, anything else = Free), cached an hour in `cf_cache` (key `workers:account-settings`). If the lookup fails, the
  last known answer is used; with none, Free (the strict limits). Every check's detail and the Overview (**Access**
  card, "Cloudflare plan") say which plan was used and how (detected, owner setting, last known, default).
- **Workers Free**: the daily limits (UTC day). Past 100 % requests fail until midnight UTC, so these are outage
  warnings.
- **Workers Paid**: the amounts included each month (Cloudflare's published pricing, checked 8 Dec 2026): Workers
  requests 10 million, D1 rows read 25 billion and written 50 million (UTC calendar month so far; Cloudflare's billing
  month starts on the subscription day, which the API doesn't give us), D1 storage 5 GB (all databases now,
  `cf:usage:d1_storage`), Workers AI 10,000 neurons a day. These are **cost** warnings: past 100 % usage is billed per
  use and nothing stops working.

Alert `usage_limit`: warning at 70 %, high at 90 %.

### Security and speed posture (`src/posture.js`; owner, 25 Dec 2026)

Hourly, so a weakening is found before it matters ("constantly improving itself so that issues are found preemptively"):

- **`cf:posture:zone`**: the Cloudflare settings every site relies on: Always Use HTTPS on, minimum TLS 1.2 or newer,
  HSTS on (≥ 6 months, all subdomains), SSL Full or Full (strict). Set on 25 Dec 2026. Needs CF_API_TOKEN with *Zone
  Settings: Read* on overyondrdev.com (added to the token 25 Dec 2026); without it the check shows as skipped (never
  failed).
- **`web:posture:headers`**: every gated host's signed-out HTTPS answer carries `Strict-Transport-Security` and
  `X-Content-Type-Options: nosniff`. Not Ops itself (a Worker can't fetch its own host), and not the `http://` redirect
  (Worker-to-Worker requests skip the zone's Always Use HTTPS; `cf:posture:zone` reads that setting instead).
- **`web:posture:speed`**: every gated host answers within 1.5 s (median of three), and the feedback widget every site
  loads stays under 250 KB (173 KB on 25 Dec 2026).

A failure raises `config_drift` (warning) through the usual state machine: an alert when it starts, reminders while it
lasts, a note when it is fixed.

`npm run check` also enforces **one name, one meaning** in the dashboard (platform-wide, 25 Dec 2026): a CSS class may not get
two different layouts in one stylesheet (`scripts/css-conflicts.mjs`), and `public/*.js` may not declare a top-level
function twice. It found a real one here: a second `approveDialog` replaced the spend-approval dialog, so *Approve more
spend this month* opened the wrong dialog and failed; it is now `approveSpendDialog`.

### Deep health checks

The signed-out checks only prove that a site sends people to the sign-in; they never touch its database. Every 5
minutes Ops also checks that each portal's **database answers** (`DEEP` in `src/checks.js`, `src/deep.js`; dashboard
group "Databases answer"). Fine = an answer within 5 seconds; each live probe is retried once (after 1.5 s) before it
counts. A failure = **site down (high)**: owners always get it.

| Check | How | Needs |
| --- | --- | --- |
| `deep:assets` | `GET https://assets.overyondrdev.com/api/ops/usage` with `X-Ops-Token`: runs in the Asset Library Worker and reads its D1 (no personal data); 200 = fine | The secret **`OPS_READ_TOKEN`** on `yondr-asset-library` and the same value as **`ASSETS_OPS_READ_TOKEN`** on `yondr-ops` (set December 2026). Without them: "not checked", no alert |
| `deep:ads`, `deep:requests`, `deep:cards` | `GET https://<ads\|requests\|cards>.overyondrdev.com/api/ops/health` with `X-Ops-Token`: runs in the portal's own Worker, reads one row of its main table (`ads`, `requests`, `clients`) and answers `{ ok, db_ms }` only (no personal data); 200 = fine. Without the right token the portal answers 401 | The Worker secret **`OPS_HEALTH_TOKEN`** on `yondr-ad-portal`, `yondr-marketing-requests` and `yondr-christmas-cards`, each with the same random value as **`ADS_OPS_HEALTH_TOKEN`**, **`REQUESTS_OPS_HEALTH_TOKEN`**, **`CARDS_OPS_HEALTH_TOKEN`** on `yondr-ops` (one value per pair). Set December 2026. Without them: "not checked", no alert |
| `deep:feedback` | `GET /api/ops/health` of the feedback tool over the **`FEEDBACK` service binding** with `X-Ops-Token: <OPS_INGEST_TOKEN>` (the token Ops already uses for the feedback tool): one read of the `feedback` table, `{ ok, db_ms }` only; 200 = fine, retried once like the others. The detail also shows how long the auto-fix run's `POST /api/ops/notify` took, **as information only**: until 9 Dec 2026 that call was the check, and the feedback Worker's cold-start schema check (about 30 D1 round trips) made it take 1.5–7 s and raise false "site down" alerts | nothing new (`OPS_INGEST_TOKEN` and the `FEEDBACK` binding). Without them: "not checked" |
| `db:yondr-feedback`, `db:yondr-ad-portal-db`, `db:yondr-asset-library`, `db:yondr-marketing-requests-db`, `db:yondr-christmas-cards` | `SELECT 1` through Ops' own **read-only** bindings (`readOnly()`): the database itself answers | nothing new |

Every portal is now checked through its own Worker (`deep:*`) and directly (`db:*`). **Rotating a token pair**:
`T=$(openssl rand -hex 32)`, then `printf %s "$T" | npx wrangler secret put OPS_HEALTH_TOKEN --name <portal Worker>` and
`printf %s "$T" | npx wrangler secret put <PAIR>_OPS_HEALTH_TOKEN --name yondr-ops` (for the Asset Library:
`OPS_READ_TOKEN` / `ASSETS_OPS_READ_TOKEN`), `unset T`. Never print or store the value. Between the two commands the
check fails for up to one run (a `site_down` alert is possible: set the second secret straight after the first). The
pairs are listed in the Keys calendar (names only).

**Adding a site** is one line in `GATE` in `src/checks.js` (plus its Worker name in `EXPECTED_INVENTORY`, and in
`BUILDS` if it deploys with Workers Builds). Keep each check's `id` stable: history, mutes and incidents hang off it.

**Launch switches** (`LAUNCHED` in `src/checks.js`): a portal that exists before it is live gets its checks written in
now, each tagged `launch: '<name>'`, and they stay off (not fetched, not shown, never alerting) until its switch is
`true`. Its Worker, database and bucket are in `EXPECTED_INVENTORY` straight away. Today:

| Switch | Turns on | When |
| --- | --- | --- |
| `tasks-staging` (**on**) | `gate:staging-tasks`, the `yondr-tasks-staging` Worker card | on since 10 Dec 2026, when `staging-tasks.overyondrdev.com` was listed in the Access Bypass app (owner's OK) |
| `tasks` (**on**) | `gate:tasks`, `deep:tasks` (`GET https://tasks.overyondrdev.com/api/ops/health`, `TASKS_OPS_HEALTH_TOKEN`), the `yondr-tasks` Worker card, Yondr Tasks in People & roles (`ROLES_TASKS`) | on since 11 Dec 2026 (first production deploy of Yondr Tasks; `tasks.` listed in the Bypass app the same day) |
| `schedule-staging` (**on**), `schedule` (**on**) | `gate:staging-schedule`; `gate:schedule`, `gate:schedule-api`, `deep:schedule` (`GET https://schedule.overyondrdev.com/api/ops/health`, `SCHEDULE_OPS_HEALTH_TOKEN`), the `yondr-schedule` / `yondr-schedule-staging` Worker cards | on since 10 Dec 2026 (the owner's "fully set this up and get it running"; both hosts in the Access Bypass app) |

## Alerts

### Alert types and default routing

| Type | Usual severity | When | Who gets it by default |
| --- | --- | --- | --- |
| `site_down` | critical | A site or the sign-in page doesn't answer or errors | **Owners always** (can't be switched off) + new people |
| `site_exposed` | critical | A private site shows content to a signed-out visitor | **Owners always** (can't be switched off) + new people |
| `deploy_failed` | high | Latest production deploy failed | new people |
| `config_drift` | warning | Access Bypass app incomplete, inventory changed, overyondr.com changed, host behind Access | opt-in |
| `usage_limit` | warning / high | Usage ≥ 70 % / 90 % of the plan: Free daily limits (outage), Paid monthly included amounts (cost; "Usage checks") | opt-in |
| `backup_failed` | high | A nightly backup failed | new people |
| `offsite_backup_failed` | high | The weekly encrypted offsite copy (Sundays) failed for one or more databases, or its retention failed | **Owners always** (can't be switched off) |
| `backup_ok_weekly_digest` | info | Mondays: the **weekly digest**: last week's backups, the last restore drill, the **offsite copy** line and the **ideas roll-up** (themes per portal with the suggested change and effort; title gets "· N new ideas") | **Owners always** (can't be switched off; their quiet hours hold it back) + opt-in |
| `autofix_started` | info | The engine started on a feedback item | opt-in |
| `autofix_merged` | info | An automatic fix is live and verified (says what was checked) | opt-in |
| `autofix_failed` | high | Checks failed or the engine gave up | new people |
| `autofix_awaiting_approval` | warning (critical for a critical bug) | An automatic fix passed its checks and waits for an owner's **Approve and publish** (what bug, which page, link to the approval screen). Reminder ("Reminder: …") every 24 hours while it waits | **Owners always** (can't be switched off); an owner's quiet hours hold it back unless the bug is critical, and it is sent at the first 5-minute run after they end; the 24-hour reminder counts from when an owner was actually told |
| `autofix_deploy_needed` | warning | An approved fix merged in a repository that is deployed by hand (`deploy: 'deployment'` in `AUTOFIX_TARGETS`: Asset Library, feedback tool, Marketing requests), and no deployment of its Worker followed within 45 minutes: someone deploys `main` (`npm run deploy`). Reminder ("Reminder: …") every 24 hours while it waits; never failed or reverted for waiting | **Owners always** (can't be switched off); an owner's quiet hours hold it back |
| `autofix_feedback_closed` | warning | A feedback item was closed (Done / Won't do) or deleted while its automatic fix was under way (fixing, PR open, waiting for approval, approved). Nothing is stopped automatically; the owner decides (Reject) | **Owners always** (can't be switched off); an owner's quiet hours hold it back |
| `autofix_reverted` | warning | An automatic fix was reverted (by an admin, or automatically after a failed deploy/site check) | new people |
| `autofix_budget_warning` | warning | This month's auto-fix Claude API spend reached 50 % / 70 % of the budget (once each a month) | **Owners always**, quiet hours ignored |
| `autofix_budget_projection` | warning | At the current pace the month will cost more than the budget (at most once a day) | **Owners always**, quiet hours ignored |
| `autofix_budget_paused` | high | Spend reached the pause level (90 %): auto-fix paused until an owner approves more | **Owners always**, quiet hours ignored |
| `autofix_budget_approved` | info | An owner approved more auto-fix spend for this month | **Owners always**, quiet hours ignored |
| `feedback_critical` | high | Feedback marked critical (sent by the feedback tool via `/api/events`) | new people |
| `feedback_later_due` | info | An owner parked feedback with **Later** and a "remind me on" date, and the day has come (`src/parked.js`, at the daily digest hour, once per item and date; the feedback database is only read) | owners (always) |
| `daily_digest` | info | Every morning (first check after 08:00 UTC by default): open problems, incidents, backups, auto-fixes (and those waiting for an owner's approval), auto-fix spend this month and forecast, and a **Directory** line (people count; names of people added to or gone from the directory since the previous digest; names only in this email to admins, never in GitHub issues) | new people |
| `error_rate` | warning / high | A Worker answered with server errors (5xx, handled ones included): ≥ 2 in 15 minutes whatever the traffic, a new one in two runs in a row, or > 2 % of ≥ 20 requests; high above 10 %. Says which site, since when, how many, when, the first line of the latest error (redacted) and links to the Errors page. **Staging Workers never send it** (the check still fails and shows) | **Owners always** (can't be switched off; their quiet hours hold it back) + new people |
| `client_errors_spike` | warning | More than `client_errors_threshold` (default 20) browser errors in 15 minutes for one project (at most hourly per project) | opt-in |
| `deploy_regression` | high | 15 minutes after a deployment, errors are clearly up or a site check started failing (link to Deploys) | new people |
| `rollback_done` | warning | An owner rolled a Worker back | **Owners always** |
| `restore_drill_failed` | high | The monthly restore drill didn't give back the same tables and rows | **Owners always** + new people |
| `key_expiring` | warning / high | A key in the calendar expires in 30 days, 14 days, or today/already | **Owners always** + the key's owner |
| `access_seats_used` | warning | Someone uses a Cloudflare Access seat | opt-in |
| `issue_assigned` | info | An issue was assigned to you | **Only the assignee, always** (not when you assign yourself; never by subscription) |
| `issue_critical` | critical | A new critical issue (by a person, from feedback, auto-fix or deploy; not for incident issues, whose incident already alerted) | **Owners always** |

"New people" = the rules a person gets when an admin adds them (they can be changed straight away).

**When alerts go out** (no spam): when a check starts failing; when it changes (e.g. down → exposed, or another host
goes missing); when it is fixed ("Resolved: …", only if people were told it broke); and every 60 minutes while a
**critical** problem lasts (setting). Events from other systems with the same `dedupe_key` (default: type + site +
title) within 60 minutes are logged but not sent again. Every delivery attempt is logged (Alerts tab →
"Recently sent": alert, channel, recipients, status, error).

Each message says, in plain words: what's wrong, which site, since when, what has been done automatically, and a link
to the dashboard. Subjects look like `Website V2 is open to the public [Critical]` / `Resolved: Ad library is down`.

### Adding a person (admins)

Dashboard → **Alerts** → *Add a person*: type a name or email and pick them from the Yondr directory (the shared
people picker; it fills the name too), or type the full address → **Add**. **Owners** can also add an
outside address (e.g. a personal inbox while company mail filtering is being set up): it receives alert emails only and
never gets sign-in or any access; the audit log marks it `external`. They start with the usual
email alerts (table above); the editor opens so you can change them. In the editor:

- **Send them**: everything / high and critical / critical only.
- **Quiet hours**: from–until in their time zone (wraps past midnight). Only **critical** alerts and the auto-fix
  spending alerts are sent then.
- **Active**: untick to pause all their alerts (owners still get site down / exposed).
- **Rules**: per alert type, email on/off and a Slack channel (one of the configured webhooks).
- **Send test alert** sends a test to their email and Slack channels; **Remove** takes them off the list.

People don't need to be admins to receive alerts; only admins can open the dashboard.

### Controlling alerts

- **Mute a check** (Status → *Mute*): 1 hour to 7 days, with a reason (logged in Incidents → Mutes). The check keeps
  running and incidents are logged; nobody is alerted. If it is still failing when the mute ends, people are told then.
- **Kill switches** (Settings, owners): Monitoring, Alerts (off = still checked and logged, nothing sent), Nightly
  backups, Auto-fix engine. Also: critical reminder interval, duplicate window, digest hour, backup retention.
- Every change is in the **Audit log** page.

### Slack

Each Slack channel is an **incoming webhook** stored as a Worker secret named `SLACK_WEBHOOK_<NAME>`, e.g.
`npx wrangler secret put SLACK_WEBHOOK_OPS` (paste the `https://hooks.slack.com/services/…` URL when asked). The
dashboard only ever shows and stores the *name*; webhook URLs never go in the repo or the database. After adding a
secret it appears in the Slack column of every person's rules. A channel gets one post per alert even if several
people route to it.

### Email transports

**Resend is the standard for all email on overyondrdev.com (owner decision, 27 Nov 2026).** Chosen by the
`email_transport` setting (Settings), else the `EMAIL_TRANSPORT` variable (`resend`):

- **`resend`** (default): Resend API with the `RESEND_API_KEY` secret (`overyondrdev.com` is verified in Resend), from
  `alerts@overyondrdev.com` ("Yondr Ops").
- **`cloudflare`**: Cloudflare Email Service. Not configured (no `send_email` binding); kept only as a fallback option.
- **`off`**: nothing is emailed (deliveries are logged as failed with the reason). Slack still works.

One email per recipient (nobody sees the others' addresses).

## Dashboard pages

The dashboard uses the platform's **UI kit** (owner's decision, 12 Dec 2026; overyondr-website-v1 handbook 13 "UI
kit"): the warm "A" look and the light collapsible sidebar (`mountSidebar()` in `public/app.js`), grouped as Overview,
Issues, Status; **Watch** (Sites & checks, Errors, Deploys, Usage); **Fix** (Auto-fixes, Ideas); **Data** (Backups,
Keys); **People** (People & roles, owners only; People & permissions; Alerts); **System** (Settings, Audit log), with
counts on Issues (open), Sites & checks (open incidents) and Auto-fixes (waiting for approval), then All portals, Sign
out and you: your picture opens **Your profile** (`#profile`; owner, 20 Dec 2026: "my profile access should be through
my profile picture in the bottom of the nav"): your photo, name, email and role, then **Your alerts**, a summary of your
own row in Alerts (status, severity, quiet hours, which alerts by email and Slack) with *Change your alerts* opening the
same editor; if you are not on the alert list it says so and points to Alerts. It changes nobody's alerts by itself. `[` folds it to a 64 px icon rail (remembered per person; the list scrolls when taller than the screen);
on phones it is a drawer behind the menu button. **Staff** (not admins) get the status page as a plain page with the
same look and no sidebar. Every person shown (People & roles, People & permissions, issue owners, issue and auto-fix
timelines, the audit log) gets their Google photo, else first and last initials (`YondrAvatar`). `public/yondr-ui.css`,
`yondr-shell.js`, `yondr-avatar.js` and the portal icon map `yondr-icons.js`/`.css` are unchanged copies of
overyondr-website-v1 `scripts/shared/` (CI compares them byte for byte). The sidebar header shows the Ops tile
(`toolIcon`); the 16-section rail scrolls with the kit's `.y-sb-scroll` when taller than the screen (`fitNav()`). Light only for now (`<html data-theme="light">`). Every page is keyboard operable, works at
375 px and has loading, empty and error states.

**Brief hiccups** (`src/resilience.js`): the dashboard retries a `GET` twice on a network error or 5xx (changes are sent
once). On the server the role lookup and the public status retry briefly, and a failing schema check is logged and the
request carries on (the tables exist); crons and the token routes still wait for the check, which is retried three
times.

**Person fields** (Alerts *Add a person*, issue assignee in *New issue*, the issue drawer and the Issues filter,
*Give someone admin access*, key owner, Audit log *Who*) use the shared Yondr directory picker
(`https://auth.overyondrdev.com/people-picker.js`, `<input data-people>`; overyondr-website-v1 docs/PLATFORM.md §8):
type a letter or two, pick with ↓/↑ and Enter. Only the Alerts field also takes outside addresses
(`data-people-external`; owners only, as before). The fields still accept a typed address, and the server checks
them exactly as before. In a modal dialog the shared picker shows its list inside the dialog itself, so it isn't
hidden behind it.

| Page | What | Who |
| --- | --- | --- |
| **Overview** (`#overview`) | Every site (status, last deploy and its result, error rate 24 h), open incidents, open issues by priority, auto-fix (on/off, spend and forecast, and a banner "N fix(es) waiting for your approval"), backups (last good one per database, last drill), alerts sent in 24 h, setup gaps (missing secrets of yondr-ops, yondr-feedback, yondr-christmas-cards: names only, via `GET …/workers/scripts/<name>/settings`), feedback (new this week per project, critical open; read-only from `FEEDBACK_DB`), keys expiring, next access review, Access seats, people directory ("103 people, updated 2 h ago", or the problem), browser errors. Each card links to its page. Cloudflare answers are cached 5 minutes in `cf_cache`; refreshes every minute | admins |
| **Issues** (`#issues`, `#issues/<id>`) | The tracker (below) | admins |
| **Usage** (`#usage`) | Where processes slow down, per portal (below, "Usage"). Counts and durations only | admins; *Refresh now* owners |
| **Ideas** (`#ideas`) | The weekly ideas roll-up and its history (below, "Ideas"); the Overview has an **Ideas** card (and a **Usage** card) | admins; *Approve — build it* and *Run now* owners |
| **Status** (`/status`, `#status`) | Sites up/down, uptime 7 / 30 days (from `check_history`), incidents of the last 7 days in plain words, last checked. Refreshes every minute (pause button); no technical detail | **all staff** |
| **Sites & checks** (`#checks`) | Every check with details, mutes, *Run checks now*; link to **Incidents** (`#incidents`) | admins |
| **Errors** (`#errors`) | Server errors per Worker (1 h, 24 h, per hour) and browser errors per project with recent examples | admins |
| **Deploys** (`#deploys`, `#deploys/<worker>`) | Recent deployments and versions per Worker (who, when, source), deploy-watch results, **Roll back** | admins; rollback owners |
| **Auto-fixes**, **Backups**, **Alerts**, **Settings** | As before; Backups adds **Restore drills** and the **Offsite copy** (owners: Copy offsite now, Generate encryption key) | admins |
| **People & roles** (`/roles`, `#roles`) | Everyone's role in every portal; change them here (below, "People & roles") | **owners** (not in the nav for admins; the API answers 403) |
| **People & permissions** (`#people`, `#people/review`) | Feedback/Ops owners and admins (change roles here), everyone across tools, remove-from-all-tools checklist, access review | admins |
| **Keys** (`#keys`) | Key-expiry calendar | admins; removing owners |
| **Audit log** (`#audit`) | Every change in ops, filter by who and what | admins |

## Issues

One place for everything that needs a person (`issues` + the append-only timeline `issue_events`).

- **Automatic**: an incident opens one (source `incident`, or `deploy` for a failed Workers Builds deploy); a check that
  breaks again while its issue is open adds to the same issue. When the incident resolves, the issue is set to
  **resolved** with "auto-resolved: incident resolved" (unless people already closed it; they can reopen it). An auto-fix
  that **fails** or is **reverted** opens one (`autofix`), a **deploy regression** opens one (`deploy`), and the
  **quarterly access review** opens one (`security`). An owner approving an idea theme opens one (`idea`, below).
- **By hand** (admins): title, description, priority (low/normal/high/critical), assignee (anyone in the directory),
  due date, site. **From feedback item**: give its number; ops copies only the title and text (redacted again), project
  and priority, and links it (`feedback:<id>`), once per open issue.
- Filters: status, priority, assignee (`none` = unassigned), source, site, text. Comments and every change go to the
  timeline with who and when.
- Alerts: `issue_assigned` to the assignee; `issue_critical` to owners for a new critical issue (or one raised to
  critical).

API (admins, CSRF header on changes): `GET /api/issues?status=active|open|…&priority=&assignee=&source=&site=&q=`,
`POST /api/issues`, `GET|PATCH /api/issues/<id>`, `POST /api/issues/<id>/comments { body }`,
`POST /api/issues/from-feedback { feedback_id }`.

## Usage

Where processes slow down in each portal. Computed **read-only** from each tool's database (`readOnly()`: SELECT only)
by `src/usage.js`, once a day on the backup cron (after the backups) and kept as **one snapshot per day** in
`usage_snapshots` (`day`, `data` JSON, `trigger` daily | refresh | first view, `created_by`, `created_at`; a refresh the
same day replaces that day's row). The page always shows the latest snapshot; the first visit computes one if there is
none. Owners can **Refresh now** (at most every 10 minutes, audited `usage.refresh`).

**Privacy:** counts and durations only. Nothing that names a person, client, request, file or feedback text is
selected into the result (feedback emails are only compared inside SQL to tell an answer from the author's own edit).
Weekly charts cover the last 12 weeks (Monday to Sunday, UTC; the running week is drawn lighter); durations use the
last 180 days. Median = half were shorter; 90 % = nine in ten were shorter.

| Portal | Shown |
| --- | --- |
| Marketing Requests | Requests submitted per week; open by status; **time in each stage** (median, 90 %, waiting now, oldest waiting; from the status history `events`: a stay starts when a request moves into a status and ends at its next status change); per request type: submitted in 12 weeks, open now, median submitted → delivered |
| Ad Campaigns | Campaigns created, ads added and copy edits per week; ads waiting for review and the oldest; **time to first review**; ads by status |
| Asset Library | Uploads (new files and versions) and downloads per week; assets awaiting approval and the oldest; **time to publish** (submitted → published); top asset types; most downloaded types |
| Feedback | Items per week; by project and type (12 weeks); open by status; **time to first answer** (first change, comment or note by someone other than the author); time to done; items without an answer |
| Christmas cards | Clients added per week; % verified (or marked OK by an admin) / % needing a look (needs review or unverified). Hidden while the card is **retired** (cards Settings) |

Each section starts with one plain sentence saying what the numbers mean (e.g. which stage requests wait longest in).
A database that is missing or can't be read only blanks its own section.

API (admins): `GET /api/usage` → `{ usage, trigger, refreshed_at }`; owners: `POST /api/usage/refresh` (CSRF header;
429 within 10 minutes of the last snapshot).

## Ideas

Every **Monday**, on the daily job and **before the backups** (so the weekly digest can include it), `src/ideas.js`
collects the feedback items of type `idea` from the last 7 days (`FEEDBACK_DB`, read-only; the Marketing Requests
widget's "Idea or improvement" is the same type), groups them by project, and asks Workers AI (the model
`src/classify.js` uses) for up to 5 **themes** per portal: a short title, which items, a **one-line suggested change**
and rough **effort** (S an hour or two, M a day or two, L a week or more). Items the model leaves out go into "Other
ideas". Without AI, or if its answer can't be read, ideas are grouped by page instead (the page says so). Once a day
at most (`_last_ideas_rollup`), so a retried cron doesn't run it twice.

**No personal data:** the model only sees the idea text (title + message, clipped), the project and the page path.
Emails, phone numbers, tokens and addresses are removed (`redact()`), and the names of people in the Yondr directory
(read-only KV) are replaced with `[name]`; the model's answer is scrubbed the same way. No author or assignee is read.

Kept with history in `idea_rollups` (period, item count, per-project counts and AI notes, `trigger` weekly | manual)
and `idea_themes` (project, title, item numbers, suggestion, effort, and once approved `approved_by`, `approved_at`,
`issue_id`). The **Ideas** page shows the latest roll-up per portal (themes, links to the feedback items) and earlier
weeks; the Overview has an Ideas card; Monday's weekly digest (`backup_ok_weekly_digest`, which owners always get)
lists every theme.

**Approve — build it** (owners, confirmed, audited `idea.approve`, CSRF): opens an Ops issue "Idea: <theme>" (source
`idea`, `source_ref idea-theme:<id>`, priority normal, site = project) with the suggestion, effort and links to the
feedback items, for the hub to pick up. Once per theme (409 after). **Run now** (owners, at most every 10 minutes,
audited `ideas.run`) makes a roll-up of the last 7 days without sending an email.

API: `GET /api/ideas` (admins) → `{ rollups: [{ …, projects, themes }] }` (latest 12); owners: `POST /api/ideas/run`,
`POST /api/ideas/themes/<id>/approve`.

## Errors

**Server errors** come from two sources, read every monitoring run with `CF_API_TOKEN`:

- **Workers analytics** (*Account Analytics: Read*): the last hour of `workersInvocationsAdaptive`
  (`sum { requests errors }` by `scriptName` and `datetimeFiveMinutes`) in one GraphQL request. Its `errors` are
  invocations that did not succeed (uncaught exceptions, exceeded CPU/memory); **a 500 a Worker returns itself counts
  as a success there**. That is how the Asset Library's two 500s on 4 Dec 2026 01:20 UTC went unseen.
- **Workers Observability** (*Workers Observability: Read*): two telemetry queries
  (`POST /accounts/<id>/workers/observability/telemetry/query`, view `events`, last 15 minutes): responses with
  `$workers.event.response.status ≥ 500` (at most 500 per run; more says "at least"), and error log lines
  (`$metadata.level = error`, type `cf-worker`) for the message. The message is the first line of the error log of a
  failed request, query strings removed and redacted like auto-fix issues (no personal data), at most 200 characters.
  Cached in `cf_cache` (key `observability:5xx`, just under one run) so the dashboard never asks twice.

Both are stored in `worker_error_stats` (`errors` and `server_errors` per 5 minutes, 8 days; totals use the larger
per bucket; each run re-reads the last hour but writes only buckets whose numbers changed, to keep D1 rows written down) and the last 15 minutes become `errors:<worker>` (alert `error_rate`; `ERRORS` in `src/checks.js`):

- **≥ 2 server errors in 15 minutes**, whatever the traffic (quiet sites: 2 errors in 5 requests is people seeing errors);
- **a new server error in each of two runs in a row** (Ops remembers the newest error it has seen per Worker:
  setting `_server_error_runs`);
- **> 2 % of requests with ≥ 20 requests** (busy sites);
- severity **high** when > 10 % of requests fail, else warning; one error alone stays fine (the detail says so).

Either source alone is enough (the detail says which one is missing and why); both missing = "not checked". Staging
Workers (`staging: true` in `WORKERS`) are checked and shown, open incidents, but never send anything; the same goes
for a staging site that is down (`gate:staging-*`), while an **exposed** staging site still alerts.

**Browser errors**: the feedback widget/tool reports JavaScript errors to `POST /api/events` (ingest token) with
`type: "client_errors"`:

```json
{ "type": "client_errors", "project": "v1", "count": 7, "window_minutes": 5,
  "sample": [{ "message": "TypeError: x is null", "source": "/js/site.js:120", "page_path": "/careers" }] }
```

`project` (letters, digits, `-`, `_`), `count` (whole number), `window_minutes` (1–1440, default 5), `sample` (up to 10
kept; message ≤ 300, source ≤ 200, page path ≤ 200 characters, query strings dropped, personal details redacted).
Answers `201 { ok, project, total_in_window, alerted }` or `422`. More than `client_errors_threshold` (Settings,
default 20) in 15 minutes for one project sends `client_errors_spike`, at most once an hour per project. Kept 8 days.

## Deploys and rollback

- **Deploys page**: `GET /accounts/<id>/workers/scripts/<name>/deployments` and `/versions` per Worker in `WORKERS`
  (cached 4–5 minutes; *Refresh from Cloudflare* skips the cache).
- **Deploy watch** (the auto-fix cron, every 5 minutes, own subrequest budget): a deployment ops hasn't seen, younger
  than an hour, is watched. Baseline: error rate of the hour before and which of the Worker's site checks
  (`WORKERS[].gates`) were already failing. 15 minutes after the deploy: a site check that started failing, or an error
  rate above max(2 %, 2 × before + 1 point) with ≥ 20 requests → `deploy_regression` (link `#deploys/<worker>`) and an
  issue. The first deployment seen for a Worker is only recorded (`baseline`).
- **Roll back** (owners only, confirm dialog, audited, `rollback_done`): needs the separate secret **`CF_DEPLOY_TOKEN`**
  (below); without it the button explains what is needed. Ops reads the deployments with that token and deploys the
  previous version (the newest earlier deployment whose main version differs from the live one) at 100 %:
  `POST /accounts/<id>/workers/scripts/<name>/deployments { "strategy": "percentage", "versions": [{ "version_id":
  "<previous>", "percentage": 100 }] }`. API: `POST /api/deploys/<worker>/rollback { version_id }` (the version the page
  showed; refused if the deployments changed meanwhile).
- **A rollback is undone by the next normal deploy from `main`** (Workers Builds or `npm run deploy`): fix or revert the
  change on `main` before merging anything else. **Database migrations (D1) are not rolled back**: the old code must
  still work with the database as it is.

## Restore drill

Proves the backups restore. On the **1st of each month**, right after the nightly backups (the same 03:17 cron), and on
demand (**Backups → Run restore drill now**, owners): for each database, the latest good backup is loaded from R2 into
the scratch D1 **`yondr-ops-restore-drill`** (binding `DRILL_DB`): every table, view and trigger there is dropped first,
the backup SQL runs in batches of 200 statements (tables first, then rows with referenced tables before the tables that
point to them, `src/restore-order.js`, so older backup files restore too; foreign-key checks deferred to the end of each
batch, also when the scratch tables are dropped), and the restored tables and per-table row counts are compared with what
the backup recorded (`backups.table_stats`; older backups: table list and total rows). Results in `restore_drills`
(Backups page, Overview, weekly backup digest); a failure sends `restore_drill_failed`. **Christmas cards** (personal
data): restored, counted, and its tables are **dropped again straight away**, also when the drill fails (`pii_dropped`).
Setting `restore_drill_enabled` (Settings) turns the monthly run off.

**Safety rule** (`npm run check`): `DROP` appears only in `src/drill.js` and only on the drill handle (`env.DRILL_DB`);
only `src/drill.js` uses `DRILL_DB`; `DELETE FROM` is allowed only on ops' own bookkeeping tables (`subscriptions`,
`subscribers`, `check_history`, `worker_error_stats`, `client_errors`, `cf_cache`, `keys_registry`). Other tools'
databases stay read-only (`readOnly()`).

## Keys (expiry calendar)

`keys_registry`: name, where it lives, owner, expiry date, rotation notes, last rotated — **never the key**. Values that
look like a key are refused. Seeded (no dates; fill them in): `GITHUB_TOKEN`, `AUTOFIX_PR_TOKEN` (PATs, ≤ 366 days),
`CF_API_TOKEN`, `CF_DEPLOY_TOKEN`, `RESEND_API_KEY` (ops and cards), `ANTHROPIC_API_KEY`, `OPS_INGEST_TOKEN`,
`GOOGLE_CLIENT_SECRET` and `SESSION_PRIVATE_JWK` (yondr-auth). Admins add and edit, owners remove; audited. Every day
(backup cron) `key_expiring` goes to owners and the key's owner at **30** and **14** days before expiry and **on the day**
(once per level; a key added late gets the most urgent level reached). API: `GET|POST /api/keys`,
`PATCH|DELETE /api/keys/<id>`.

## People & permissions

- **Directory**: everyone in the feedback tool's `admins` list, alert subscribers, issue assignees, the ad library's
  `users` (email, role, last seen) and marketing requests' `users` (name, email, role, active, last seen), all read-only.
  Nothing beyond name, email, role and last seen is shown. "Last seen" per tool: ops (`ops_seen`, every API call, at
  most one write per 10 minutes), feedback (its `activity`), ad library and requests (`last_seen_at`).
- **Feedback tool & Ops roles** (owner/admin) are changed here **through the feedback tool's own admin API**, as the
  signed-in admin: `GET/POST/DELETE https://feedback.overyondrdev.com/api/admins` (`POST { email, role }`,
  `DELETE { email }`) with that person's own `yondr_session` cookie (nothing else of theirs), `X-Yondr-Feedback: 1` and
  `Origin: https://ops.overyondrdev.com`, so its rules apply (only owners change owners, nobody removes themselves) and
  its 403s are shown as they are. The call goes over the **service binding `FEEDBACK`** (Worker `yondr-feedback`; no
  public egress, no same-zone fetch loop); without the binding it falls back to `fetch` of the public host. Ops never
  writes `FEEDBACK_DB`. Every change, done or refused, is in the audit log (`permission.feedback_admin.*`) with the actor.
  Locally (`DEV_EMAIL`) there is no session cookie, so changes are refused by the feedback tool; that's expected.
- Other tools' roles are read-only with **Manage in <tool>** links; a person's drawer has a **Remove from all tools**
  checklist.
- **Access review**: everyone with an admin-type role (feedback owner/admin, ad library admin/editor, requests
  admin/lead/marketing), with last seen; not seen for 90 days (or never) is flagged. On the **first weekday (UTC) of
  January, April, July and October** the backup cron opens the issue "Quarterly access review <year> Q<n>" with this
  checklist, assigned to an owner and announced to every owner (`issue_assigned`), due in 14 days; once per quarter.
  Owners can open one any time.
- API: `GET /api/directory`, `POST|DELETE /api/permissions/feedback-admins`, `POST /api/access-review/open` (owners).

## People & roles

Owner's decision, 4 Dec 2026: *"ops should have control over the entire site and all portals and profiles"*: one
place where **owners** see everyone's role in every portal and grant or remove them. Each portal still enforces its own
roles, and every change is logged in the portal and here.

- **Owners only** (Ops' owner = `owner` in the feedback tool's admin list): the page (`/roles`, `#roles`) is not in
  admins' navigation and `GET/PUT /api/roles` answers 403 to admins (and staff never reach the API).
- **One table**: a person per row (name and title from the people directory, `directory:v1`, read only), a column per
  portal: **Feedback** (Admin, Owner), **Asset Library** (Contributor, Brand admin, Owner; no role = Viewer), **Ad
  Campaigns** (Editor, Admin; no role = Viewer), **Marketing Requests** (Marketing team, Marketing lead, Admin; no role
  = Requester), **Christmas Cards** (Admin, Owner; no role = staff), and **Yondr Tasks** (Admin, Owner:
  app roles; no role = workspace and project roles only, managed in Tasks). Each cell is a select of that portal's roles plus
  its "no role". Search, a portal filter, **Add person** (shared directory picker, `<input data-people>`), and each
  portal's rule hint under *Each portal's rules* and in the confirm dialog.
- **Confirm** before any admin- or owner-level grant or removal (roles marked `admin: true` by the portal); other
  changes save straight away. The cell says *Saved*, or the portal's answer in plain words (e.g. "This is the last owner.
  Make someone else an owner first."); the other cells are unaffected.
- **How a change happens** (`src/roles.js`): ops never writes another tool's database. It calls the portal's own
  `PUT /api/ops/roles { email, role }` (`role: null` = no role) over a **service binding** (`FEEDBACK`, `ROLES_ASSETS`,
  `ROLES_ADS`, `ROLES_REQUESTS`, `ROLES_CARDS`; without one, a plain fetch of the public host) with the owner's **own**
  `yondr_session` cookie (nothing else of theirs), the portal's own CSRF header (`X-Yondr-Feedback`, `X-Yondr-Assets`,
  `X-Yondr-Ads`, `X-Requested-With: mrp`, `X-Yondr-Cards`) and `Origin: https://ops.overyondrdev.com`. The portal signs
  the real person in, applies **its own rules** and audits the change with `"via": "ops"`. No shared token can change a
  role. Reads use `GET /api/ops/roles` (`{ portal, roles: [{ id, label, admin }], none_label, hint, people: [{ email,
  name, role, locked, granted_by, granted_at }] }`). Each portal's README has its contract.
- **Who may use each portal's endpoint** (the portal decides): Feedback, Asset Library and Christmas Cards: their
  **owners**; Ad Campaigns and Marketing Requests: their **admins** (their owners from `OWNER_EMAILS` are always admins).
  An Ops owner without that role in a portal sees that portal's 403 in its column.
- **Never locks out**: nobody changes their own role from Ops (refused here and by every portal; the cells are
  disabled); owners from a portal's `OWNER_EMAILS` secret show "set in the site's settings" and can't be changed; every
  portal keeps its last owner/admin (409); Marketing Requests turns a deactivated person back on in the portal first.
- **Resilience** (handbook 08, rule 13): each portal is read on its own, with 3 tries and an 8-second timeout; one
  portal down shows "<Portal> didn't answer. The other portals are fine; try again in a minute." in a banner and its
  column says *Not available*, while the rest works. Changes are sent once.
- **Audit**: every attempt, done or refused, is in the audit log (`roles.set`: portal, email, role, result).
- API: `GET /api/roles` → `{ portals: [{ id, label, manage, ok, error?, roles, none_label, hint }], people: [{ email,
  name, title, roles: { <portal>: { role, locked, granted_by, granted_at } } }], me }`; `PUT /api/roles { portal, email,
  role }` → `{ ok, changed, portal }` or `{ error, portal }` with the portal's status (502 when it didn't answer).

## Cron usage

Still **3 cron triggers** (Workers Free: 5 per account):

| Cron | Runs |
| --- | --- |
| `*/5 * * * *` | Monitoring: gate checks, Cloudflare checks (builds, Access, inventory, usage, **server errors**, **Access seats** daily), state machine, incidents → issues, uptime history, daily digest |
| `2-59/5 * * * *` | Auto-fix queue, watch and verification, spend checks, **deploy watch** |
| `17 3 * * *` | On Mondays first the **ideas roll-up**; backups (Mondays: the weekly digest), then (`src/daily.js`) the **offsite copy** on Sundays, the **restore drill** on the 1st, **key expiry**, the **quarterly access review**, the **usage snapshot**, retention of `check_history` (35 days) and error stats (8 days) |

## APIs for other systems

Server-to-server calls send the shared secret in **`X-Ops-Token: <OPS_INGEST_TOKEN>`** (at least 32 characters; a
shorter or missing token disables these endpoints). No cookie, no CSRF header. The token opens only these six:

### `POST /api/events` — raise an event

```bash
curl -X POST https://ops.overyondrdev.com/api/events \
  -H "X-Ops-Token: $OPS_INGEST_TOKEN" -H "Content-Type: application/json" \
  -d '{"type":"feedback_critical","title":"Checkout page broken","site":"v1","source":"yondr-feedback",
       "message":"Feedback #12 marked critical.","url":"https://feedback.overyondrdev.com/admin#item-12"}'
```

| Field | Required | Notes |
| --- | --- | --- |
| `type` | yes | one of the alert types above |
| `title` | yes | ≤ 200 characters |
| `severity` | no | `info` \| `warning` \| `high` \| `critical`; default = the type's usual severity |
| `site`, `source`, `message`, `url` | no | `url` must be `https://` |
| `dedupe_key` | no | default `type|site|title`; repeats within the duplicate window aren't sent again |

Answers `201 { ok, id, duplicate: false, recipients }`, `200 { duplicate: true }`, `401` (token), `422` (invalid),
`429` (over 300 events/hour).

### `POST /api/autofix/events` — the auto-fix engine reports progress

Create (no `id`): `{ repo, title, feedback_id?, project?, classification?: "objective"|"subjective",
classification_reason?, severity?: "low"|"normal"|"high"|"critical", status?, issue_url?, pr_url?, merge_sha?, actor?, message? }`
→ `201 { autofix }`. Update: same fields plus `id` → `200`. Every call appends a line to the entry's timeline
(`actor`, `status`, `message`). `repo` must be in `ALLOWED_REPOS` (`src/checks.js`); URLs must be
`https://github.com/Overyondrdev/…`; `merge_sha` a full 40-character SHA. Statuses: `queued`, `triaged`, `fixing`,
`pr_open`, `awaiting_approval`, `approved`, `checks_failed`, `merged`, `deployed`, `verified`, `failed`, `reverted`,
`rejected`, `owner_rejected`, `cancelled`. Moving to `fixing`, `awaiting_approval`, `verified`, `failed`/`checks_failed` sends
`autofix_started`, `autofix_awaiting_approval`, `autofix_merged`, `autofix_failed` (`merged` sends nothing: the fix is
announced once verified). `merged` starts the verification clock (`merged_at`); `awaiting_approval` (sent by
`autofix-guard` when it passes) starts the 24-hour reminder clock (`awaiting_at`). Reports can't undo a decision: a
late `pr_open` doesn't move a fix out of `awaiting_approval`/`approved`, and `failed` (the closed pull request) doesn't
move a fix out of `owner_rejected` (`effectiveStatus` in `src/autofix.js`).

### `POST /api/autofix/feedback` — the feedback tool reports an item (auto-fix triage)

Sent by `yondr-feedback` for every new item and every change of type or priority (its README "Yondr Ops"):
`{ feedback_id, type, priority, project, asset?, title?, message, url?, path?, page_title?, screenshots?: ["/api/attachments/<id>"],
admin_url?, reason?, status?, created_at? }`. No personal data (no author; e-mail addresses are removed again here).
→ `201`/`200 { autofix, decision: "rejected"|"triaged"|"queued"|"unchanged", started }`, `401`, `422`. Rules: "Auto-fix".

Workflow runs also report their **Claude API cost** here (every outcome: PR opened, needs a human, failure):
`cost_usd` (number, US$, or `null`), `cost_unknown` (`true` when the cost couldn't be read: counted as $2.00) and
`run_id` (`<run id>-<attempt>`; a repeated report of the same run is counted once). A bad cost never rejects the call;
it is counted as unknown. See "Auto-fix → Spending".

### `POST /api/autofix/implement` — an owner chose Implement in the feedback tool

Sent by `yondr-feedback` when an **owner** clicks **Implement** on an item (its README "Owner decisions"). The same fields
as `/api/autofix/feedback` (no personal data), plus `section?: { heading, trail }`, `answers?: [{ question, answer }]`,
`note?`, `interpretation?`, `confirmed?`, `round?` (question rounds so far) and `mode?: "check" | "team"` (`reason?` with
team). → `200 { state, message, questions?, interpretation?, round?, estimate: { usd, spent, budget, pause_at, paused, line },
autofix_id?, issue_url?, started? }`, `401`, `422`. `state`: `questions` · `no_repo` · `no_workflow` · `forbidden` ·
`needs_workflow_update` · `switched_off` · `queued` · `building` · `failed` · `under_way` · `with_team`. See "Auto-fix →
Owner's Implement".

### `POST /api/autofix/validity` — "Still valid?" for one feedback item (on demand)

Sent by `yondr-feedback` when someone clicks **Check again** on an item. Same fields as `/api/autofix/feedback`, plus
`created_at` and `section?`. → `200 { result: "fixed" | "changed" | "still_valid" | "cant_tell", summary, evidence: [..],
checked_at, commits: [{ sha, date, message, url }], cancelled }`. See "Auto-fix → Still valid?".

### `GET /api/autofix/config`

`{ "autofix_enabled": false, "reason": "switched_off" }`: the gate the repositories' `autofix.yml` workflow reads
before doing anything. `autofix_enabled` is `true` only when the kill switch is on (owners, Settings; default **off**)
**and** auto-fix is not paused for the monthly budget. `reason`: `null` (enabled), `"switched_off"` or `"budget"`.
Also readable by signed-in admins (with `switched_on`, `autofix_max_per_hour` and this month's `budget`).

### Dashboard API for approving fixes (admins see; owners decide)

- `GET /api/autofix/:id/approval`: what the owner needs to decide, live from GitHub: `bug` (title, text, page,
  expected/actual, screenshot links in the feedback tool, feedback link), `pr` (number, link, `files_url` = Files tab,
  `head_sha`, `+additions`/`-deletions`, files), `checks` (`state`: passed / pending / failed / none, and each run).
- `POST /api/autofix/:id/approve` `{ "head_sha": "<the commit you looked at>" }` (owners, CSRF header): only for
  `awaiting_approval`. Refused if the pull request moved on, is closed/merged, or a check failed. Turns on auto-merge
  (squash) pinned to that commit (GraphQL `enablePullRequestAutoMerge`, `expectedHeadOid`), or merges it straight away
  when GitHub says it is already mergeable ("clean"). → `approved` (or `merged`), audited (`autofix.approve`), a short
  comment on the PR (no names). If GitHub refuses, it stays `awaiting_approval` and the error is shown.
- `POST /api/autofix/:id/reject` `{ "reason": "…" }` (owners, CSRF header): closes the pull request with a short
  comment (the reason stays in Ops), → `owner_rejected`, opens an Ops issue "Auto-fix rejected by an owner: …" so a
  person takes the bug, audited (`autofix.reject`).

### Dashboard API for spending (admins; approval owners only)

- `GET /api/autofix/spend`: this month's budget picture (`spent`, `forecast`, `effective`, `pause_at`, `paused`,
  `warnings`…), approvals and the cost of every run.
- `POST /api/autofix/budget/approve` `{ "amount_usd": 25 }` (owners, CSRF header): approve more spend for the current
  month (whole dollars 1–100, default 25). Audited (`autofix.budget.approve`), sends `autofix_budget_approved`.

### Dashboard API for backups (admins; offsite copy owners only)

- `GET /api/backups` → `{ backups, databases, bucket, offsite }`; `offsite` = `{ configured, missing, key_error,
  key_fingerprint, bucket, last_run: { started_at, finished_at, ok, files, failed }, files, last_ok, line }` (never a
  secret). The Overview's `backups.offsite` has the same fields without `files`.
- `POST /api/backups/offsite/run` (owners, CSRF header): copy the latest backups offsite now (202; 409 when not set up;
  429 within 10 minutes of the last run). Audited (`backups.offsite`).

## Auto-fixes and one-click revert

Dashboard → **Auto-fixes**: every entry with its status, classification, links (feedback item, issue, PR, commit) and
the full timeline. `autofix_events` is append-only: it is the audit log.

**Approve and publish / Reject** (owners, confirm dialog; owner's decision 2 Dec 2026): no automatic fix goes live
without an owner's approval. A fix whose guard passed shows **Waiting for approval** with the bug as reported (text,
page, screenshot links, feedback item), the change (files, +/- lines, a link to the pull request's Files tab), the
checks and the page. The Overview and the Auto-fixes tab say "1 fix waiting for your approval"; the daily digest lists
them. See "Dashboard API for approving fixes".

**Revert** (admins, confirm dialog) on a `merged` / `deployed` / `verified` fix:

1. Ops checks with GitHub that the fix's squash commit (`merge_sha`, one parent) is still the **latest change to every
   file it touched** on `main`. If a later commit changed one of them, it **refuses** and links to the fix's pull
   request, where GitHub's own **Revert** button merges the changes properly. Also refused: merge commits, more than 30
   files, submodules/symlinks, repos not on the allowed list, a revert already opened.
2. It builds a commit on top of `main` whose tree puts every touched file back exactly as it was before the fix
   (added files deleted, renamed files renamed back) — GitHub has no revert API, so this uses the git data API.
3. Pushes branch `autofix-revert/<id>-<sha7>`, opens PR **"Revert: <title>"** with label `autofix-revert`, and turns
   on auto-merge (squash) if the repository allows it; otherwise the timeline says to merge it by hand.
4. Records who asked and when (`reverted_by`, `reverted_at`, `revert_pr_url`, status `reverted`), logs every step,
   and sends `autofix_reverted`.

Commit messages and PR text contain no names or emails (the repositories are public).

## Auto-fix

Bugs reported in the feedback tool can be fixed automatically by **Claude Code in GitHub Actions**, under the owner's
rules (`overyondr-website-v1` → `docs/OPERATIONS.md` §6.3), which are binding:

- Only feedback of type **bug** can be auto-fixed.
- Only **objective** bugs: verifiable against a clear expected behaviour (JavaScript errors, broken links/404s, a form
  that doesn't submit, broken layout or overflow at 375 px, text differing from its source, sign-in failures, missing
  images). **Subjective** issues (look, wording, tone, colour, layout preference), **even critical**, are **never**
  auto-fixed: they wait for a person.
- Objective **critical** bugs start immediately; other objective bugs are **queued**.
- Everything is logged (Auto-fixes tab, `autofix_events`), humans can revert any fix in one click, and people get
  `autofix_*` alerts. The kill switch **`autofix_enabled`** (Settings, owners) is **off** by default.
- Spending: **$50 a month**, owners warned at 50 % / 70 % and when the forecast is over budget, auto-fix **pauses at
  90 % ($45)** until an owner approves more (see "Spending").

### The flow

```text
feedback tool ─ new item / type or priority changed ─► POST /api/autofix/feedback (X-Ops-Token)      [yondr-feedback]
  (also feedback_critical → /api/events for critical items of any type)
                                │
ops triage (src/triage.js) ─────┤ type ≠ bug ...................................► rejected ("not a bug"), logged
                                │ project not in PROJECT_REPOS ...................► triaged: a person decides
                                │ Workers AI: subjective / unsure / error ........► triaged: a person decides (never an issue)
                                │ repo has no auto-fix workflow ..................► triaged: a person fixes it
                                │ objective ......................................► queued
                                │     kill switch off, or paused for budget: stays queued, nothing starts
                                │     critical: starts now (≤ 10/hour in total)
                                │     others: the 5-minute run starts ≤ autofix_max_per_hour (default 3)
                                ▼
"start" = GitHub issue in the target repo (GITHUB_TOKEN), then label `autofix` (+ `autofix-critical`)  → fixing,
          autofix_started
                                ▼
.github/workflows/autofix.yml (target repo)                                                             [GitHub]
  gate:    label added by an AUTOFIX_ACTORS account on its own issue? ops marker on line 1? kill switch on and
           not paused for budget (GET /api/autofix/config)?
  fix:     Claude Code edits files + runs the build (read-only token, no git/gh/web) → patch + the run's cost
           or "needs_human" → comment on the issue, ops: failed, autofix_failed
  publish: fresh checkout, mechanical guardrails (forbidden paths, ≤ 10 files, ≤ 200 lines, no binaries/symlinks),
           commit, push autofix/ops-<id>, PR "Auto-fix: <title>" labelled autofix (AUTOFIX_PR_TOKEN) → pr_open
.github/workflows/autofix-guard.yml: same guardrails on the PR (every push) → awaiting_approval (auto-merge stays
           OFF; a new push turns it off again and needs a new approval), or checks_failed.
                                ▼
owner approval (src/approval.js): autofix_awaiting_approval to owners (reminder every 24 h; never timed out)
  Ops → Auto-fixes → the fix: the bug, the diff summary, the checks, the page
  Approve and publish (owners, confirmed, audited) → auto-merge (squash) on with GITHUB_TOKEN, pinned to the commit
           seen (or merged now if GitHub says "clean") → approved. GitHub merges only when the required checks pass.
           Portals (AUTOFIX_TARGETS staging): staging first: the owner also ticks "I tried this change on staging"
           (staging_checked, audited); the screen and the alert say how (npm run deploy:staging on autofix/ops-<id>).
  Reject (owners, confirmed, audited) → PR closed with a short comment → owner_rejected, an Ops issue for a person
.github/workflows/autofix-report.yml: merged → ops "merged" + merge_sha; closed → failed; CI failed → checks_failed
                                ▼
ops watch (src/verify.js, every 5 minutes, 2 minutes after monitoring)
  backstop: asks GitHub about open autofix PRs (merged / closed); no PR 3 hours after the issue → failed;
            pr_open with every check green (incl. guard) and no auto-merge → awaiting_approval (lost guard report)
  merged:   waits for the Workers Builds production build of merge_sha (CF_API_TOKEN) → deployed
            deployed by hand (AUTOFIX_TARGETS deploy 'deployment'): waits for the Worker's first deployment after the
            merge instead (it can't tell the commit) → deployed; none after 45 minutes → autofix_deploy_needed to the
            owners (then every 24 h); never verified before it, and site checks count only from the deployment
            build failed, or one of the repo's site checks (AUTOFIX_TARGETS gates) starts failing after the merge
            → automatic revert (same code as the Revert button, actor "auto-revert") → reverted, autofix_reverted
            (revert impossible → failed + autofix_failed, critical, "revert in GitHub")
            15 minutes live with everything fine → verified, autofix_merged (says what was checked)
```

Statuses: `rejected` (not a bug) · `triaged` (waits for a person) · `queued` · `fixing` · `pr_open` ·
`awaiting_approval` (waits for an owner) · `approved` · `owner_rejected` · `checks_failed` · `merged` · `deployed` ·
`verified` · `failed` · `reverted` · `cancelled` (the feedback item was closed or deleted before the fix started).

### Owner's Implement (`src/implement.js`; owner's decision, 4 Dec 2026)

> "as an owner I need the ability to have the system implement feedback from the feedback widget, deny feedback, leave it
> for later, and reject feedback. The implementation needs to be seamless. If the feedback is ambiguous then the owner
> should be prompted with questions t make it perfect."

Automatic triage above still only ever acts on **objective bugs**. An owner's explicit **Implement** in the feedback
admin can send **any** item (a design change, copy, an idea) to the same builder, with the same guardrails, budget and
**owner approval**. Deny / Later / Reject live in the feedback tool (its README); Later and Rejected count as closed here
(a queued fix is cancelled, one under way is marked), and **Later** dates come back as `feedback_later_due` reminders.

```text
owner clicks Implement (feedback admin) ─► POST /api/autofix/implement (X-Ops-Token)
  1. a fix already under way ............................► under_way (its progress shows on the item)
  2. ambiguity check (Workers AI, the classifier's model, temperature 0; at most 2 rounds):
       not clear ......................................► questions: 1–4 short questions, multiple choice where possible,
                                                           plus the AI's interpretation. No issue. The owner answers in the
                                                           feedback admin; answers come back with the next call.
       AI can't answer and nothing answered yet ........► two plain questions (what should change, how we know it's done)
  3. project without a repository ......................► no_repo     ┐
     repository without the auto-fix workflow .........► no_workflow │ "Send it to the team instead?" → mode "team":
     needs a forbidden area (AI, or keywords without AI)► forbidden   │ a normal GitHub issue with the brief, no autofix
     not an objective bug and the workflow doesn't read  │             │ label and no ops marker (an Ops issue when GitHub
       the owner-request marker yet ...................► needs_workflow_update ┘ can't) → the item is Planned.
  4. kill switch off ...................................► switched_off (told plainly; nothing queued)
  5. budget (src/budget.js): paused / no room / 10 an hour ► queued (starts when spend allows or an owner approves more)
  6. otherwise ........................................► startFix now: GitHub issue (line 1 the ops marker, line 2
                                                           `<!-- yondr-ops:mode=implement -->`, the brief, the owner's answers,
                                                           the report, the repo's forbidden areas) + label `autofix`
                                                           → the workflow → PR → guard → awaiting_approval → owner's Approve
                                                           and publish → merge → verify (or revert) → the item is Done
```

- **Brief** (`autofixes.brief`, JSON; also in the Auto-fixes entry): goal, changes, done-when checks, the
  interpretation (confirmed or not), the owner's answers and note. Everything is redacted (`redact()`) and escaped
  before it reaches GitHub; no names or emails (the repositories are public). The issue says "an owner", never who.
- **Owner-request mode in the workflow**: a non-bug needs the repository's `autofix.yml` to read the marker on line 2
  (its rule 7 otherwise stops at anything that isn't an objective bug). Ops reads the workflow file from GitHub
  (`GITHUB_TOKEN`, cached an hour) and offers "Send it to the team" until it does. Objective bugs don't need it.
- **Estimate**: about $2 a run (`BUDGET.estimateUsd`; most cost less) and this month's spend, shown on Implement.
- **Progress back to the feedback item** (`syncProgress`, over the `FEEDBACK` binding, event `progress`, once per state):
  `queued` → `building` (issue open, PR being made) → `awaiting_approval` → `publishing` (approved, merged, deploying) →
  live (the existing `verified` event: Done; once it has reached the item, progress `live` confirms it and
  `progress_state` becomes `live`, so Ops and the item agree). `failed` (the item becomes Planned: a person takes it),
  `cancelled`, `with_team`. Sent for every fix linked to a feedback item; the 5-minute auto-fix run sends whatever was
  missed, and `live` for any verified fix still marked at an earlier step (whatever its age). A reverted fix ends at
  `reverted` and an owner-rejected one at `rejected`, once the `reverted` / `rejected` event has reached the item: these
  set Ops' own `progress_state` only (the feedback tool's outcome events already set the item's state, and it doesn't
  take them as progress). The same run heals older rows of these kinds too, at most 5 a run.
- **Approval stays**: the alert `autofix_awaiting_approval` now carries the change summary (files, +/− lines, the
  pull request's Files tab) and says when it is an owner's request; Approve and publish / Reject as before, owners only.
  Preview URLs stay off (`preview_urls: false`), so the Files tab is the preview of the change.
- Later edits of the feedback item never re-triage an owner's request (`decision: "unchanged"`).

### Still valid? (`src/validity.js`; owner's decision, 4 Dec 2026)

> "the tool needs to check that the feedback is still valid. Sometimes people will leave feedback and it might have been
> implemented or changed before the feedback can be implemented. A Check needs to happen so we can know if it's still
> valid or not. If it's clearly been fixed then the feedback listing needs to not be valid for review any longer"

- **When**: before every owner's Implement (before any question), on demand (**Check again** on the item), and daily
  (backup cron, `runDaily`) for open items (New, In review, Agreed, Planned, Later) whose repository has a commit on
  `main` after the item was left or last checked: at most 8 a day, oldest check first (`validity_checks`).
- **Evidence**, read server-side with `GITHUB_TOKEN`, never anyone's session (the sites need sign-in, so the page's source
  at `main` stands in for the live page): commits on `main` since the item was left touching the page's source
  (V1 `src/v1/pages/<page>.html`, V2 `src/pages/<page>.astro`; other repositories: the whole repository), the page's
  current source text around the section, a verified auto-fix for the same item, other Done feedback on the same page.
  The repository comes from `VALIDITY_REPOS` (`src/checks.js`): the auto-fix projects plus Tasks (`tasks-portal`), the
  Deck Builder (`builder`), the Brand Schedule (`schedule`) and V3 (25 Dec 2026; public repositories, read only; this
  gives them no auto-fix). **Comments on assets** (an Asset Library deck or flyer) are never judged on code: Ops answers
  Can't tell and the daily job skips them; the feedback tool checks them against the asset's versions.
- **Result**: **Fixed** (clear evidence: a verified auto-fix for this item, or Workers AI saying fixed with confidence
  ≥ 0.85 *and*, for V1 and V2, a change to this page's source; for the other tools the merged changes' messages are the
  evidence, e.g. feedback #183 and tasks-portal#23), **Changed** (the page changed, may no longer apply; AI unsure or down),
  **Still valid** (no change since, or AI says the problem is still there), **Can't tell** (no repository, no token, an
  error). With a plain summary (owner, 25 Dec 2026: for someone with no code experience, about this issue; never commits,
  code or files; e.g. "The heading this was about now reads X, so this looks fixed"; the technical points stay in the
  evidence), up to 4 evidence points and the
  time. Text is redacted before it reaches the model.
- **Fixed** → Ops cancels a fix that hasn't started (`cancelled`, timeline note; never anything on GitHub) and the
  feedback tool moves the item to **Already fixed** (out of review, never deleted, reopenable; the author gets a kind
  note). Daily results go to the feedback tool as event `validity`; on demand and before Implement the answer comes back
  directly. **Changed** and **Can't tell** stay in review, flagged for the owner; on Implement, Changed asks
  "Implement anyway?" (`validity_ack`).

### Feedback loop (`src/feedbackloop.js`)

The feedback item and its fix stay in step, both ways.

**Feedback → Ops.** The feedback tool reports to `POST /api/autofix/feedback` when an item is closed (**Done**,
**Won't do**, **Later**, **Rejected** or **Already fixed**, `reason: "status"`), deleted or withdrawn (`reason: "deleted"`, `status: "deleted"`), or reopened. The safe
rule (never merge, never revert, never close anything automatically):

| The fix is | Item closed or deleted | Item reopened |
| --- | --- | --- |
| `queued`, `triaged` (nothing started) | → **`cancelled`**, timeline note, no alert | — |
| `cancelled` | — | triaged again (the normal rules) |
| `fixing`, `pr_open`, `checks_failed`, `awaiting_approval`, `approved` | **marked** (`feedback_closed_at`, `feedback_closed_as`), timeline note, **`autofix_feedback_closed`** to the owners (once). The approval screen shows "The feedback item was closed…"; **Approve and publish** then needs an explicit confirmation (`confirm_closed: true`, audited), **Reject** is the expected answer | the mark is removed |
| finished (`merged`, `deployed`, `verified`, `reverted`, `failed`, …) | timeline note only | — |

**Ops → feedback.** When a fix is **verified** (`src/verify.js`), **reverted** (Revert button or automatic) or
**rejected** by an owner, Ops calls the feedback tool's own API, `POST https://feedback.overyondrdev.com/api/ops/autofix`
`{ feedback_id, autofix_id, event, live_since? }`, over the service binding `FEEDBACK` with `X-Ops-Token`
(`OPS_INGEST_TOKEN`), `X-Yondr-Feedback: 1` and `Origin: https://ops.overyondrdev.com`. Ops never writes `FEEDBACK_DB`.
The feedback tool sets **Done** with *"Fixed automatically — live since <date>"* (verified) or **In review** with a
comment (reverted / rejected), keeps **Won't do** (internal note instead), does it once per fix and event, and emails the
author (its README "Emails to authors"). Each call is in the fix's timeline and the audit log (`feedback.autofix_sync`).
A failed call (network, 5xx) is retried by the 5-minute auto-fix run (`feedback_sync_pending`); a 4xx (item deleted)
is not. The same run also calls `POST /api/ops/notify`, so author emails that waited for their hour go out.

**Admins** (Auto-fixes tab): open an entry for its timeline and links (feedback item, issue, PR, commit); **Mark
objective / Mark subjective** on entries that are `queued` or `triaged` (logged with your name; it sticks when the
feedback changes later, and the AI is not asked again); **Revert** on merged/deployed/verified fixes. **Owners**:
**Approve and publish** / **Reject** on fixes waiting for approval. The feedback
admin links each item to `https://ops.overyondrdev.com/#autofix/feedback/<feedback id>`. "Also show items that are not
bugs" shows the `rejected` ones.

**Classifier** (`src/classify.js`): Workers AI `@cf/meta/llama-3.3-70b-instruct-fp8-fast` (as the feedback tool's
summaries) with the owner's definitions and few-shot examples, temperature 0, strict JSON. An objective verdict needs
confidence ≥ 0.75; anything else (low confidence, unreadable answer, error, no AI) is **subjective**.

**Which repository** (`src/checks.js`): `PROJECT_REPOS` maps the feedback project (v1, portal → website-v1; v2 →
website-v2; ads → digital-ads-portal; assets → asset-library; requests → marketing-request-portal; cards → christmass-cards; feedback →
yondr-feedback; ops → yondr-ops). `AUTOFIX_TARGETS` says which repos have the workflows (`workflow: true`: website-v1
and website-v2 today), the Worker whose build is watched and the site checks that must stay fine.

**Guardrails** (enforced mechanically twice, in `autofix.yml` → publish and in `autofix-guard.yml`): no changes to
sign-in (`auth/`, the Worker in `src/worker/` or `worker/`, any `*session.js`), Wrangler config, `.github/`,
migrations, `package.json`/lockfiles, `.npmrc`/`.nvmrc`, `scripts/`, `_headers`/`_redirects`, CLAUDE.md, git/tool
config (plus V1's `v2/`, `ad-portal/` and self-hosted Squarespace CSS); at most **10 files** and **200 changed lines**;
no binaries, symlinks or submodules. The issue text has no personal data (see "Security model → Privacy"; the
classification says "an admin", not who), and the report's HTML and @mentions are neutralised.

### Spending (owner's rules: $50 a month, approval before going past it)

Auto-fix runs Claude Code with a **Claude API key**, paid per use. The owner's rules (`docs/OPERATIONS.md` §6.3):
a monthly budget, warnings before reaching it, a warning ahead of time when the month is heading over it, and **no
spending past the limit without the owner's approval**. How it works (`src/budget.js`):

- **Cost per run.** After Claude finishes, `autofix.yml` reads the action's `execution_file` output (a JSON list of the
  run's messages, `$RUNNER_TEMP/claude-execution-output.json`) and takes `total_cost_usd` from the final
  `type: "result"` entry. It reports it with every outcome (PR opened, needs a human, failure). If the cost can't be
  read, it reports `cost_unknown: true` and ops counts **$2.00** for that run. Stored in `autofix_costs`, per calendar
  month (UTC); each entry's timeline says what its run cost.
- **Settings** (owners, audited): `autofix_monthly_budget_usd` (default **50**), `autofix_pause_at_pct` (default
  **90**, i.e. $45), warnings `autofix_warn_first_pct` / `autofix_warn_second_pct` (default **50** / **70**).
- **Effective budget** = monthly budget + whatever owners approved this month. **Pause level** = budget × pause % +
  approved this month ($45, or $70 after approving $25): an approval gives exactly the amount approved.
- **Forecast** = spent so far ÷ days elapsed (at least 3, so the 1st doesn't produce wild numbers) × days in the month,
  plus $2 for every objective fix queued or in progress.
- **Alerts** (owners always, can't be switched off, quiet hours don't apply; plain text: spent so far, forecast, what is
  paused, a link to the Spend panel): `autofix_budget_warning` at 50 % and 70 % of the effective budget (once per
  level per month; a jump past both sends one); `autofix_budget_projection` when the forecast is over the effective
  budget (at most once a day); `autofix_budget_paused` at the pause level; `autofix_budget_approved`. Checked after
  every reported cost and in the 5-minute auto-fix run.
- **Paused** (spend ≥ pause level): triage still classifies and queues; nothing starts (no issue is opened, critical
  ones included); `GET /api/autofix/config` answers `autofix_enabled: false, reason: "budget"`, so a workflow that
  starts anyway stops at its gate. Separately, a new fix only starts if this month stays within the budget with $2 for
  it and for every fix still in progress.
- **Approve more** (owners only): Auto-fixes → **Spend** (also in Settings) → *Approve more spend this month*: an amount
  (default $25, at most $100 per approval), confirm. CSRF-checked, audited, owners get `autofix_budget_approved`. It
  counts for the **current month only**; on the 1st everything starts again from the normal budget.
- **Spend panel** (Auto-fixes tab and Settings): spent this month, forecast, budget, pause level, approvals, cost per fix.
- **Daily digest**: month-to-date spend and forecast.
- **Hard backstop**: set the Claude Console workspace's **monthly spend limit to $60** (Console → the workspace →
  Limits). Ops pauses at $45 first; the Console limit stops the key even if ops or a workflow misbehaves. If owners
  approve more than $10 extra in a month (so spend could pass $60), **raise the Console limit too**, or runs fail with a
  spend-limit error (reported as "needs a human").

### Setup (owner; nothing runs until all of this is done and `autofix_enabled` is on)

1. **An ops GitHub account.** Use a dedicated machine user (e.g. `yondr-ops-bot`) that is a member of `Overyondrdev`
   with **Write** access to the repositories in `ALLOWED_REPOS`. Its login goes into `AUTOFIX_ACTORS`. (A GitHub App
   works too: its bot login, e.g. `yondr-ops[bot]`, goes into `AUTOFIX_ACTORS`; the workflow passes the list as the
   action's `allowed_bots`.)
2. **Tokens of that account** (fine-grained PATs, resource owner Overyondrdev, only the `ALLOWED_REPOS`
   repositories, expiry ≤ 1 year, calendar it):
   - `GITHUB_TOKEN` (**Worker secret** on yondr-ops): Contents RW, Pull requests RW, Issues RW. Opens issues and
     labels, revert PRs, reads PR state.
   - `AUTOFIX_PR_TOKEN` (**GitHub org secret**, Actions, selected repositories: the ones with the workflows):
     Contents RW, Pull requests RW. Pushes `autofix/ops-<id>`, opens the PR (the guard uses it only to turn auto-merge
     *off* after a new push). Auto-merge is turned on by Ops (`GITHUB_TOKEN`) when an owner approves. It must not be
     the Actions `GITHUB_TOKEN`: what that token does starts no workflows (no CI on the PR, no report on merge). It can
     be the same PAT as `GITHUB_TOKEN`.
3. **`ANTHROPIC_API_KEY`** (GitHub org secret, selected repositories): a Claude API key created in **Claude Console**
   (platform.claude.com → API keys), in a workspace with a **monthly spend limit of $60** (owner decision 27 Nov: browser
   only, no Terminal step; the $60 backstop is above ops' own $45 pause, see "Spending"). The **Claude GitHub App** (github.com/apps/claude) is *not* needed: the
   workflow deliberately gives Claude the job's read-only `GITHUB_TOKEN` and does every write itself. Installing the
   app is harmless but unused.
4. **`OPS_INGEST_TOKEN`**: one random value (`openssl rand -hex 32`) as a **Worker secret** on `yondr-ops` and on
   `yondr-feedback` (`npx wrangler secret put OPS_INGEST_TOKEN` in each), and as a **GitHub org secret** (selected
   repositories).
5. **Org variable `AUTOFIX_ACTORS`** (Settings → Secrets and variables → Actions → Variables): the ops account's login,
   comma-separated without spaces if more than one. Unset = the workflows never run.
6. **In each repository with the workflows** (website-v1, website-v2, and the portals once their workflow pull requests
   are merged: digital-ads-portal, asset-library, christmass-cards, marketing-request-portal, yondr-feedback):
   - Labels `autofix`, `autofix-critical`, `autofix-revert` (Issues → Labels; GitHub also creates them on first use).
   - Settings → General → **Allow auto-merge**: on (used when an owner approves a fix, and by revert PRs).
   - Branch protection / ruleset on `main`: **require the CI status check** (`build`; `check` in digital-ads-portal and
     marketing-request-portal; asset-library has no ruleset yet and auto-merge off: add both first) and, recommended, the
     **`guard`** check (Auto-fix guard), so auto-merge waits for them. Without a required check, auto-merge would merge
     as soon as the PR is mergeable. **Required approvals: 0** (owner's decision, 2 Dec 2026): ordinary pull requests
     need no review, and the owner approves each automatic fix **in Ops** (Approve and publish) instead of in GitHub.
     Don't require CODEOWNERS review for all paths: an approved fix would then wait for a GitHub review as well.
   - Settings → Actions → General → Workflow permissions: "Read repository contents" is enough (every job declares its
     own minimal `permissions:`). "Allow GitHub Actions to create and approve pull requests" stays **off**.
   - Fork pull request workflows: keep "Require approval for all outside collaborators".
7. **Cloudflare**: `CF_API_TOKEN` (see "Secrets") lets ops watch the Workers Builds deploy of the fix; without it
   verification relies on the site checks alone (and says so). The `AI` binding is in `wrangler.jsonc`.
8. Deploy yondr-ops and yondr-feedback (`npm run deploy` in each), merge the workflow files in each target repo.
9. **Turn it on**: Settings → Auto-fix engine → on (and "Auto-fixes started per hour"). Try it with a harmless objective
   bug (e.g. a deliberately broken link on a test page) and watch the Auto-fixes tab.

### Turning it off, reverting

- **Budget pause**: automatic at the pause level (see "Spending"); an owner's approval lifts it for the month.
- **Off**: Settings → Auto-fix engine → off. Nothing new starts (queued items stay queued); a workflow that starts
  afterwards stops at its gate. Faster still: delete the `AUTOFIX_ACTORS` variable (no workflow runs at all) or revoke
  `ANTHROPIC_API_KEY`/`AUTOFIX_PR_TOKEN`.
- **Revert a fix**: Auto-fixes → the entry → **Revert this fix** (opens a revert PR, auto-merge on), or the Revert button
  on the fix's pull request in GitHub. Ops reverts automatically when the build of the fix fails or the site breaks
  within 15 minutes of going live.
- **Stop one fix in progress**: before the PR exists, cancel the workflow run (Actions tab); once it exists, it waits
  for an owner anyway: **Reject** it in Ops (or close it in GitHub; ops marks a closed PR failed). After an approval,
  click "Disable auto-merge" on the PR before it merges.

### Adding a repository

1. Copy `.github/workflows/autofix.yml`, `autofix-guard.yml` and `autofix-report.yml` from a repository that has them
   (the portals' versions are the closest model for an app with a Worker and tests). In all three adapt `FORBIDDEN`
   (identical in autofix.yml and autofix-guard.yml: sign-in, roles, CSRF, the Worker's gate, schema/migrations,
   staging, CI, dependencies of that repo), in `autofix.yml` the repository's rules, check and test commands in the
   prompt and in `--allowedTools` (e.g. `Bash(npm run check)`, `Bash(npm test)`), the Node setup, and in
   `autofix-report.yml` the CI workflow's `name:` under `workflow_run.workflows`. The gate stops with a notice (and
   tells Ops) until `OPS_INGEST_TOKEN`, `ANTHROPIC_API_KEY` and `AUTOFIX_PR_TOKEN` reach the repository.
2. Do setup step 6 for the repo, and add it to the selected repositories of the org secrets and variable and to the
   PATs.
3. In ops `src/checks.js`: `AUTOFIX_TARGETS` with `workflow: 'main'` (`src/builders.js`: it counts as having a builder
   only once `.github/workflows/autofix.yml` is on its main branch, read from GitHub once an hour, so the owner's merge
   of the workflow PR switches it on with no Ops change), its `worker`, `deploy` (`'builds'` for Workers Builds,
   `'deployment'` for a deploy by hand), `live`, `gates` (GATE and DEEP check ids) and `staging` (staging first: the
   owner confirms before Approve and publish); `FORBIDDEN_AREAS` in plain words; `ALLOWED_REPOS`; with tests.

**Repositories with a builder (Dec 2026).** Website V1 and V2 (always). The portals, each once the owner merges its
workflow pull request: the ad library (`digital-ads-portal`, Workers Builds), the Asset Library (`asset-library`, by
hand), Christmas cards (`christmass-cards`, Workers Builds), Marketing requests (`marketing-request-portal`, verified by
the Worker's next deployment) and the feedback tool (`yondr-feedback`, by hand). **Not Ops** (`workflow: false`): a
builder changing the monitoring, approval and revert system that watches it could switch off its own guardrails, so Ops
changes always go to a person ("Send it to the team").

### Security model (public repositories)

- **Who can start a fix**: only an `autofix` label added by an `AUTOFIX_ACTORS` account to an issue that such an
  account opened, with the ops marker on its first line. On public repos strangers can open issues and comment but
  can't add labels; comments never trigger anything; pull requests from forks never get these secrets.
- **What Claude can do**: read and edit files in the checkout and run the build/link check. No `Write`, git commit or
  push, `gh`, `curl` or web tools; strict allow-list (`--permission-mode default`). Its GitHub token is the job's
  read-only token. Its only secret is `ANTHROPIC_API_KEY` (a prompt injection could at worst spend up to the
  Console spend limit or leak that key: revoke and rotate it if ever in doubt).
- **What reaches main**: only a patch that passed the mechanical checks twice, as a PR that merges only after the
  required checks. The PAT is used only in steps that never run Claude or repository code. Ops verifies after deploy
  and reverts automatically.
- **Prompt injection**: the feedback text is written by signed-in Yondr staff; it is quoted in the issue as data, with
  HTML and @mentions neutralised, and the prompt tells Claude to treat it as data. The guardrails hold whatever the
  text says.
- **Privacy** (owner's condition for public issues): the issue and PR are public, so personal details must stay
  private. The feedback tool sends no author, assignee, voter or commenter, and ops keeps only the fields it knows
  (anything else in the payload is dropped). Both redact the text, title, URL, path, page title and asset name
  (`redact()`, identical in both repositories): e-mail addresses; phone numbers (international and local formats);
  street addresses (house number + street word, with the town and postcode/ZIP that follow); UK postcodes anywhere;
  URL parameters whose name contains key/token/secret/password/auth/session/signature/code, Bearer/Basic credentials
  and well-known token formats. Screenshots are never sent: the issue only says how many there are (they stay behind
  the Yondr sign-in). The classification says "an admin", not who. The feedback widget tells people reporting a bug
  that it may be shared publicly and not to include personal or confidential details.

## Backups

Every night at **03:17 UTC** (cron `17 3 * * *`; or **Back up now** in the Backups tab) each database is exported —
schema from `sqlite_master`, then every row as `INSERT` statements, read 1,000 rows at a time — gzip'd and stored in R2
bucket `yondr-ops-backups` at `backups/<db>/<YYYY-MM-DD>.sql.gz`:

| Database | Binding | Notes |
| --- | --- | --- |
| `yondr-feedback` | `FEEDBACK_DB` | also the admin list |
| `yondr-ad-portal-db` | `ADS_DB` | |
| `yondr-asset-library` | `ASSETS_DB` | Asset Library (read-only; backed up nightly) |
| `yondr-marketing-requests-db` | `REQUESTS_DB` | |
| `yondr-christmas-cards` | `CARDS_DB` | **personal data** (client names and addresses) |
| `yondr-ops` | `DB` | this tool |

Other tools' databases are bound here but **only read**: every query goes through `readOnly()` (`src/readonly.js`),
which refuses anything but `SELECT`, and `npm run check` fails if code uses those bindings without it. Ops never
deletes live data.

**Retention** (Settings, owners): daily backups 30 days; the backup of the **1st of each month 12 months**, the same for
every database. **Personal-data** databases (Christmas cards: client addresses, which are kept and curated per rep) are
backed up the same way; only owners can download them. Only files under `backups/` matching the pattern are ever deleted. Each run is logged (size, tables, rows,
duration, error); a failure sends `backup_failed`; Mondays send `backup_ok_weekly_digest`.

Every **Sunday** an encrypted copy of the latest good backups also goes to a **second Cloudflare account** (below).

**Download**: Backups tab → *Download* (admins; streamed from R2; logged). Christmas-cards backups: **owners only**.

### Restore

Restore into a **new, empty** database first; never over live data without the owner's say-so.

```bash
# 1. Get the file (Backups tab → Download, or from R2):
npx wrangler r2 object get yondr-ops-backups/backups/yondr-feedback/2026-11-27.sql.gz --remote --file=feedback.sql.gz
gunzip feedback.sql.gz                                  # → feedback.sql
# 2. Load it into an empty database and check it:
npx wrangler d1 create yondr-feedback-restore
npx wrangler d1 execute yondr-feedback-restore --remote --file=feedback.sql
npx wrangler d1 execute yondr-feedback-restore --remote --command "SELECT COUNT(*) FROM feedback"
```

3. To put it back in service (owner approval): either point the tool's `wrangler.jsonc` `database_id` at the restored
   database and deploy it, or — to keep the same database — `wrangler d1 export` the live one first, then empty it and
   run the file against it. For "undo the last hour" on the *live* database, D1 **Time Travel** is usually better:
   `npx wrangler d1 time-travel restore <db> --timestamp=<ISO time>` (30 days, no backup needed).

Each file starts with `PRAGMA defer_foreign_keys = true;`, then every table, then the rows (referenced tables' rows
before the tables that point to them, since 1 Dec 2026), then indexes, triggers and views. Files written before then put
each table's rows straight after its table, in alphabetical order; to restore one of those by hand, run the drill's
`restoreOrder()` over it first, or create all tables before running the rows.

### Offsite copy (second Cloudflare account)

The nightly backups sit in the same Cloudflare account as the live databases: if that account were lost or locked, both
would go together. So every **Sunday** (backup cron, `src/daily.js`; owners can also press **Copy offsite now** in the
Backups tab) `src/offsite.js` copies the **latest good backup of every database** to R2 bucket
**`yondr-backups-offsite`** in the owner's **second Cloudflare account** (`daaee4f6…348c`), over R2's S3-compatible API
(Signature Version 4, implemented in plain JS) with an access key that can only read and write that one bucket.

- **Encrypted first, every file** (AES-256-GCM, WebCrypto) with the secret `OFFSITE_BACKUP_KEY` (32 random bytes,
  base64). Nothing leaves unencrypted, Christmas-card addresses included. File: `offsite/<db>/<YYYY-MM-DD>.sql.gz.enc`
  (the day of the backup), format `YOB1` | key fingerprint (8 bytes of SHA-256 of the key) | IV (12) | ciphertext + tag.
- **The owner keeps a copy of `OFFSITE_BACKUP_KEY` outside Cloudflare** (password manager). Ops never stores it
  anywhere else: a key that only lived in the lost account would make the offsite copy useless. The Backups tab shows
  the configured key's fingerprint so the owner can check it matches their copy.
- **Retention offsite**: per database the **8 newest** weekly copies and the **first copy of each of the 12 newest
  months**. Only objects matching `offsite/<db>/<day>.sql.gz.enc` are ever deleted (`deleteObject` refuses anything
  else; `npm run check` enforces it). Retention only runs when every copy of that run succeeded.
- Logged in D1 table `offsite_copies` (database, backup day, size, SHA-256 of the encrypted file, error). The Backups tab
  and Overview say e.g. *"Offsite copy: 2026-12-06, 6 files, OK"*; Monday's `backup_ok_weekly_digest` includes it; a
  failure sends **`offsite_backup_failed`** to owners (always).
- **Not set up** (any of the five settings below missing): nothing runs, nothing alerts; Overview → Setup gaps and the
  Backups tab say *"Offsite copy not set up"*.

| Setting | Kind | Value |
| --- | --- | --- |
| `OFFSITE_R2_ENDPOINT` | var (`wrangler.jsonc`) | `https://daaee4f62a02d2fa043f8e3c9eb4348c.r2.cloudflarestorage.com` |
| `OFFSITE_R2_BUCKET` | var (`wrangler.jsonc`) | `yondr-backups-offsite` |
| `OFFSITE_R2_ACCESS_KEY_ID` | secret | *Access Key ID* of an R2 API token in the second account, **Object Read & Write**, that bucket only |
| `OFFSITE_R2_SECRET_ACCESS_KEY` | secret | its *Secret Access Key* |
| `OFFSITE_BACKUP_KEY` | secret | 32 random bytes, base64: Backups tab → **Generate encryption key** (owners; made in your browser, shown once, never sent to Ops) or `openssl rand -base64 32` |

**Setting it up (owner, browser only)**

1. Sign in to Cloudflare and switch to the **second account** (account menu → the account whose ID is `daaee4f62a02d2fa043f8e3c9eb4348c`, named after the owner).
2. **R2 Object Storage** → if asked, **enable R2** (the free tier is enough; Cloudflare may ask for a payment method).
   → **Create bucket** → name `yondr-backups-offsite`, location *Automatic*, default storage class *Standard* → Create.
   Leave public access **off** and add no custom domain.
3. **R2 Object Storage → Manage R2 API Tokens** (or *API Tokens* on the R2 overview) → **Create API token** →
   name `yondr-ops offsite backups`, permission **Object Read & Write**, **Specify bucket(s)** → `yondr-backups-offsite`
   only, TTL: 1 year (put the date in Ops → Keys) → Create. Copy the **Access Key ID** and **Secret Access Key**
   (shown once). Don't paste them in chat or email.
4. Ops → **Backups** → **Generate encryption key**. Save the key in your password manager (outside Cloudflare) first.
5. Switch back to the main account (ID `3fac6c19097c5692e17198cffa818085`) → **Workers & Pages** → `yondr-ops` → **Settings →
   Variables and Secrets** → **Add**, type **Secret**, three times: `OFFSITE_R2_ACCESS_KEY_ID`,
   `OFFSITE_R2_SECRET_ACCESS_KEY`, `OFFSITE_BACKUP_KEY` → **Deploy**.
6. Ops → **Backups**: the key fingerprint matches the one shown when you generated it → **Copy offsite now** → refresh
   after a minute: *"Offsite copy: <today>, 6 files, OK"*. In the second account the bucket shows `offsite/…` files.

### Restore from the offsite copy

Only needed when the main account (or its backups) is unavailable.

1. Second Cloudflare account → **R2** → `yondr-backups-offsite` → `offsite/<db>/` → the newest `<day>.sql.gz.enc` →
   **Download**. (Or `npx wrangler r2 object get yondr-backups-offsite/offsite/<db>/<day>.sql.gz.enc --remote
   --file=<day>.sql.gz.enc` while logged in to the second account.)
2. Decrypt with the key you kept (Node 22, no dependencies; this repository):
   ```bash
   read -rs OFFSITE_BACKUP_KEY && export OFFSITE_BACKUP_KEY      # paste the key, Enter (not saved in history)
   node scripts/decrypt-offsite.mjs yondr-feedback-2026-12-06.sql.gz.enc feedback.sql.gz
   gunzip feedback.sql.gz                                         # → feedback.sql
   ```
   It checks the key fingerprint and the GCM tag: a wrong key or a damaged file is refused, never half-decrypted.
3. Continue with **Restore** above from step 2 (load into a new, empty database in whichever account is in use).

## Security model

- Yondr sign-in on every request except `/brand/*`, `/robots.txt` and the six token endpoints. Pages → 302 to
  `loginUrl(request)`, API → 401 JSON. No Cloudflare Access fallback. `workers_dev`/`preview_urls` false.
- Admin role from the feedback tool's `admins` table on every API request; signed-in staff who aren't admins only get
  `GET /api/me` and `GET /api/status/public`. Owner-only: Settings, spend approval, rollback, restore drill on demand,
  removing keys, PII downloads.
- Role changes go through **each portal's own API** as the signed-in person (only their `yondr_session` cookie is
  forwarded, over the service bindings `FEEDBACK`, `ROLES_ASSETS`, `ROLES_ADS`, `ROLES_REQUESTS`, `ROLES_CARDS`); each
  portal applies its own rules and audits "via ops"; ops never writes another tool's database. People & roles is
  owners only.
- `DROP` only in the scratch database `DRILL_DB` (`npm run check`); Christmas-card data is dropped from it straight after
  each drill.
- **CSRF**: every state change needs `X-Yondr-Ops: 1` and `Origin` = `https://ops.overyondrdev.com`. No CORS at all.
- **Ingest token** compared in constant time; never accepted on the admin API.
- Dashboard CSP `default-src 'none'`, no inline scripts or styles, `frame-ancestors 'none'`, `noindex`. The one outside
  origin is `https://auth.overyondrdev.com` in `script-src` and `connect-src`: the shared people picker and the
  directory it reads (`/api/people`, with the visitor's own session); and `https://lh3.googleusercontent.com` in
  `img-src` for people's Google photos (UI kit avatars, `referrerpolicy="no-referrer"`).
- `DEV_EMAIL` is honoured on `localhost` only (`.dev.vars`), never in `wrangler.jsonc` (`npm run check` fails).
- **Brand type** (Exposure and Milling from 205TF; overyondr-website-v1 handbook 13 "Brand type"): the dashboard and
  `/status` load `/yondr-type.css` first. The font files are licensed, never in this repository (`npm run check` fails
  on any 205TF font file); the Worker serves them at `/fonts/*` from the private R2 bucket `yondr-v1-licensed-fonts`
  (binding `YONDR_FONTS`, read only) to any signed-in staff member (the status page is for all staff), same-origin only
  (no CORS, `Cross-Origin-Resource-Policy: same-origin`, `private` caching). Signed out: the sign-in redirect.
- Other tools' databases: read-only wrapper; webhook URLs and tokens only in secrets.

## Secrets

Set each with `npx wrangler secret put NAME` (or dashboard → Workers → yondr-ops → Settings → Variables, type
**Secret**). Settings → "Secrets and connections" shows which are set (never their values).

| Secret | Needed for | How to create, exact permissions |
| --- | --- | --- |
| `CF_API_TOKEN` | Deploy, Access, inventory, usage, server-error and Access-seat checks; Deploys page; setup gaps | **User** API token (My Profile → API Tokens → Create; the Workers Builds API rejects account-owned tokens). Account `3fac6c19…8085` only, all **Read**: *Account · Workers Scripts: Read* (also deployments, versions and secret names), *Account · Workers Builds Configuration: Read*, *Account · Access: Apps and Policies: Read*, *Account · Access: Users: Read* (**new**, Access seats), *Account · D1: Read*, *Account · Workers KV Storage: Read*, *Account · Workers R2 Storage: Read*, *Account · Account Analytics: Read* (usage and server errors), *Account · Workers Observability: Read* (**new**, 5xx responses and error messages; without it `errors:<worker>` counts only failed invocations and says so), and *Zone · Zone Settings: Read* on overyondrdev.com (security posture, 25 Dec 2026). Existing tokens: edit the token and add *Access: Users Read* |
| `CF_DEPLOY_TOKEN` | **Roll back** only | A **separate** user API token, account `3fac6c19…8085` only, *Account · Workers Scripts: Edit*. Only owners can use it (rollback button). Without it rollback is unavailable and the button says so. Set an expiry and put it in the Keys calendar |
| `GITHUB_TOKEN` | One-click and automatic revert; auto-fix issues; pull-request backstop | Fine-grained personal access token of the **ops GitHub account** ("Auto-fix" → Setup; or a GitHub App token), resource owner **Overyondrdev**, *Only select repositories*: the ones in `ALLOWED_REPOS`. Repository permissions: **Contents: Read and write**, **Pull requests: Read and write**, **Issues: Read and write** (labels), Metadata: Read (automatic). For auto-merge, enable *Settings → General → Allow auto-merge* in each repo. Expiry ≤ 1 year: calendar it |
| `OPS_INGEST_TOKEN` | `/api/events`, `/api/autofix/*` | Random, ≥ 32 characters: `openssl rand -hex 32`. The same value goes to the feedback tool (Worker secret) and GitHub Actions (org secret) |
| `TASKS_OPS_HEALTH_TOKEN` | Deep check `deep:tasks` (on since 11 Dec 2026) | Set 10 Dec 2026, the same random value as `OPS_HEALTH_TOKEN` on `yondr-tasks` (piped between the two `secret put` commands, never printed). Opens only `GET /api/ops/health` |
| `SCHEDULE_OPS_HEALTH_TOKEN` | Deep check `deep:schedule` | Set 10 Dec 2026, the same random value as `OPS_HEALTH_TOKEN` on `yondr-schedule` (piped between the two `secret put` commands, never printed). Opens only `GET /api/ops/health` |
| `ADS_OPS_HEALTH_TOKEN`, `REQUESTS_OPS_HEALTH_TOKEN`, `CARDS_OPS_HEALTH_TOKEN` | Deep checks `deep:ads`, `deep:requests`, `deep:cards` | Random, ≥ 32 characters: `openssl rand -hex 32`, **one value per pair**: the same value goes to `yondr-ad-portal`, `yondr-marketing-requests` and `yondr-christmas-cards` respectively as their `OPS_HEALTH_TOKEN` secret ("Deep health checks" → rotating). Opens only `GET /api/ops/health` (`{ ok, db_ms }`, no personal data). Without one, its check shows "not checked" and Overview lists it under setup gaps |
| `ASSETS_OPS_READ_TOKEN` | Deep check `deep:assets` | Random, ≥ 32 characters: `openssl rand -hex 32`. The **same value** goes to the Asset Library as its `OPS_READ_TOKEN` secret (asset-library README). Read-only, usage numbers only, no personal data. Without it `deep:assets` shows "not checked" and Overview lists it under setup gaps |
| `RESEND_API_KEY` | `resend` transport only | Resend → API Keys → *Sending access*, domain `overyondrdev.com` |
| `SLACK_WEBHOOK_<NAME>` | Slack alerts | Slack → Apps → Incoming Webhooks → Add to channel → copy URL. One secret per channel, e.g. `SLACK_WEBHOOK_OPS` |
| `OFFSITE_R2_ACCESS_KEY_ID`, `OFFSITE_R2_SECRET_ACCESS_KEY` | Offsite copy | R2 API token in the **second** Cloudflare account (`daaee4f6…348c`), **Object Read & Write**, bucket `yondr-backups-offsite` only ("Offsite copy" → Setting it up). Expiry ≤ 1 year: calendar it |
| `OFFSITE_BACKUP_KEY` | Offsite copy (encryption) | 32 random bytes, base64 (Backups → *Generate encryption key*, or `openssl rand -base64 32`). **Keep a copy outside Cloudflare.** Never rotate without keeping the old key (older copies need it) |

Bindings: `AI` (Workers AI, the auto-fix classifier; about one small request per bug report, against the 10k
neurons/day free allowance); `DRILL_DB` (D1 `yondr-ops-restore-drill`, `456502b9-…`, already created: scratch database
for the restore drill only); `FEEDBACK` (service binding to Worker `yondr-feedback`: the feedback loop and role changes in People &
permissions and People & roles); `ROLES_ASSETS`, `ROLES_ADS`, `ROLES_REQUESTS`, `ROLES_CARDS`, `ROLES_TASKS` (service bindings to
`yondr-asset-library`, `yondr-ad-portal`, `yondr-marketing-requests`, `yondr-christmas-cards`, `yondr-tasks` (Tasks live since 11 Dec 2026): People & roles only,
each portal's `/api/ops/roles` with the owner's own session); `DIRECTORY` (KV `yondr-directory`, `5339d657…0536`, owned by the sign-in Worker `yondr-auth`: ops only
reads `directory:meta` and, for the digest's names, `directory:v1`. KV bindings can't be made read-only, so
`npm run check` enforces it: only `src/directory.js` touches it, with `get` only).

Plain variables (in `wrangler.jsonc`, safe to commit): `YONDR_AUTH_PUBLIC_JWK`, `ALLOWED_EMAIL_DOMAINS`,
`EMAIL_FROM`, `EMAIL_FROM_NAME`, `EMAIL_TRANSPORT`, `OFFSITE_R2_ENDPOINT`, `OFFSITE_R2_BUCKET`. Keep every variable there: `wrangler deploy` replaces dashboard
plain-text variables.

## First deploy (owner approval needed: new Worker, host, database and bucket)

1. **D1**: `npx wrangler d1 create yondr-ops` → copy the `database_id` into `wrangler.jsonc` (replacing
   `TO-BE-CREATED`) in a PR. The schema is created automatically on first use.
2. **R2**: `npx wrangler r2 bucket create yondr-ops-backups` (private; no public access, no custom domain).
3. **Email**: set the `RESEND_API_KEY` secret (Resend → API Keys, sending access, domain `overyondrdev.com`). DMARC is
   `p=reject`, so never send from another domain.
4. **Secrets**: as in the table above (`CF_API_TOKEN`, `OPS_INGEST_TOKEN` at least; `GITHUB_TOKEN` before the first
   revert; Slack webhooks as wanted).
5. **Deploy**: `npm ci && npm run deploy` (creates the Worker, the `ops.overyondrdev.com` custom domain and both crons).
6. **Sign-in**: add `ops.overyondrdev.com` to the Access application **"Yondr sites (Google sign-in)"** (Bypass), and a
   line for it to `SITES` in `overyondr-website-v1/auth/src/pages.js`. The catch-all `*.overyondrdev.com` Access app is
   Bypass too (owner: no Access seats, ever), so the Worker's own sign-in check is the only lock.
7. **Docs**: add the Worker, host, D1 `yondr-ops` and R2 `yondr-ops-backups` to `docs/OPERATIONS.md` §1 and
   `docs/PLATFORM.md` §1 in `overyondr-website-v1` (OPERATIONS.md §2 rule 5).
8. **Check** in Incognito: `/` sends you to the sign-in page and back; a non-admin lands on the Status page (`/status`)
   and gets 403 from everything else; `/api/status` answers 401 signed out. In the dashboard: *Run checks now*, add yourself in Alerts and *Send test alert*,
   *Back up now* and download one backup.
9. Auto-fix: section "Auto-fix" → "Setup" (the feedback tool's `OPS_INGEST_TOKEN` secret turns on its reports).

## Deploy

`npm run deploy` (runs `check` and `test`, then `wrangler deploy`). It works from Claude cloud sessions too: the
dashboard is bundled into the script, so there are no static assets to upload. Bundle: about 513 KiB (205 KiB
gzipped); the free plan allows 3 MB. Never set `DEV_EMAIL` on the deployed Worker.

## Rollback

- Code: Cloudflare dashboard → Workers → yondr-ops → Deployments → pick the previous version → *Rollback*, or
  `npx wrangler rollback`. Data is untouched (schema changes are additive). (Ops' own **Deploys → Roll back** works for
  yondr-ops too, but if the bad version broke the dashboard use the Cloudflare dashboard.)
- Stop everything fast without deploying: Settings → switch off Monitoring / Alerts / Backups, or delete the cron
  triggers in the dashboard (Workers → yondr-ops → Settings → Triggers).
- Ops can't break the sites it watches: it only reads them (HTTP GETs, read-only DB queries, read-only CF token). The
  only write outside its own data is a revert pull request, which still goes through each repo's checks.

## Local development

```bash
npm ci
printf 'DEV_EMAIL="ada.owner@overyondr.com"\nOPS_INGEST_TOKEN="local-test-token-0123456789abcdef0123456789"\n' > .dev.vars
npx wrangler d1 execute yondr-feedback --local --command "CREATE TABLE IF NOT EXISTS admins (email TEXT PRIMARY KEY, role TEXT NOT NULL DEFAULT 'admin', added_by TEXT, added_at TEXT NOT NULL); INSERT OR IGNORE INTO admins (email, role, added_at) VALUES ('ada.owner@overyondr.com', 'owner', 'x')"
npm run dev            # wrangler dev --local --test-scheduled --local-upstream localhost:8787
# http://localhost:8787                       the dashboard, signed in as DEV_EMAIL (X-Dev-Email header = someone else)
# http://localhost:8787/__scheduled?cron=*/5+*+*+*+*    run monitoring once (real signed-out GETs to the sites)
# http://localhost:8787/__scheduled?cron=17+3+*+*+*     run backups once (local D1 and R2)
```

Seed a few people and feedback items in the local `yondr-feedback` / `yondr-ad-portal-db` databases to see the
directory and Overview filled. `X-Dev-Email: cy.staff@overyondr.com` (a browser extension or Playwright's
`extraHTTPHeaders`) shows the staff view: only `/status`. Role changes in People & permissions are refused locally
(no session cookie to forward). The service bindings show "not connected" in `wrangler dev` unless those Workers
run locally too (`wrangler dev` of each, or a small stand-in Worker with the same `name` answering `/api/ops/roles`
with fictional people); People & roles then shows each missing portal as *Not available*, as when a portal is down.

`--local-upstream localhost:8787` matters: otherwise `wrangler dev` rewrites every request's URL to the route
(`ops.overyondrdev.com`) and `DEV_EMAIL` (localhost only) is ignored. Emails are written to `.wrangler/tmp/email/`
by the local `send_email` simulator. Use `--local` only; never run commands against the remote databases without the
owner's say-so.

`npm run check` · `npm test` · `npm run deploy:dry`.

**Layout check** (handbook 13: previews and text never overlap, no clipped text, no sideways scroll): with `npm run dev`
running and some local data, `npm run check:layout` opens every view, the issue and auto-fix drawers and two dialogs
at 375, 768, 1024, 1280 and 1440 px and lists any problem (exit 1). `-- --shots DIR` also saves 2x screenshots.
`scripts/layout.mjs` is a byte-identical copy of the canonical overyondr-website-v1 `scripts/layout.mjs` (change it there first); it measures boxes, not pixels. It needs a Playwright
installed globally (`npm i -g playwright && npx playwright install chromium`; Claude cloud sessions have one), not a
dependency here; without one it says so and exits 0. Ops has no feedback widget, so the feedback-tab strip isn't checked.
Big numbers (`.kpi .v`) shrink with their card; a status dot and its site name sit in `.site-name`.

## Known limits and TODO

- **Workers AI usage**: the GraphQL dataset/field (`aiInferenceAdaptiveGroups.sum.totalNeurons`) is not confirmed in
  Cloudflare's docs. If the query fails, that one check shows "not checked" and the others still work. Confirm with
  the GraphQL explorer once the token exists and adjust `src/cloudflare.js`.
- **Workers Free CPU limit** (10 ms per invocation, cron included): monitoring is almost all network wait and fits;
  backups gzip in the Worker, so a large database may exceed it on the free plan (the run then fails and
  `backup_failed` is sent). Fine on Workers Paid (30 s default).
- **Subrequests**: one monitoring run makes ~25 outbound requests plus alerts (free limit 50). The auto-fix run has
  its own cron (own budget): ≤ 3 issues (2 requests each), ≤ 6 pull-request/build lookups, an automatic revert ≤ 45.
  On Workers Free a revert plus other lookups in the same run can exceed 50; the revert then fails and `autofix_failed`
  (critical) asks a person to revert in GitHub. Fine on Workers Paid.
- If the monitoring run itself crashes (e.g. D1 unavailable), no alert can be sent: watch `yondr-ops` errors in
  Workers Observability, and the daily digest stops arriving.
- **Server-error dimension**: `datetimeFiveMinutes` on `workersInvocationsAdaptive` is not confirmed against the live
  schema; if the query fails the `errors:*` checks show "not checked". Confirm with the GraphQL explorer once the token
  exists and adjust `fetchErrorBuckets` in `src/errors.js` (e.g. to `datetimeMinute`, summing per 5 minutes).
- **Access seats**: needs *Access: Users Read*; the response field `access_seat` is read per user. Without the
  permission the check shows "not checked".
- **Restore drill on Workers Free**: D1 allows 50 queries per invocation on the free plan (1,000 on Paid); the drill runs
  one batch per 200 statements plus a count per table, so large databases can exceed it on Free and the drill is then
  recorded as failed (`restore_drill_failed`). Fine on Workers Paid. Decompressing a large backup can also exceed the free
  10 ms CPU limit.
- Cron triggers: Workers Free allows 5 per account; this Worker uses 3 (monitoring, auto-fix, backups). If the
  account has no free slot, `wrangler deploy` fails: drop `2-59/5 * * * *` from `wrangler.jsonc`; the auto-fix queue
  and verification then stop (triage and critical starts still work; revert by hand).

## Tour

The dashboard's tutorial (owner, 13 Dec 2026; handbook 13 "Tours"): the UI kit's `public/yondr-tour.js` and `yondr-tour.css` (unchanged copies, CI compares). Shown **once, on an admin's first visit**, tracked by login in D1 (`tour_progress`; `GET`/`POST /api/tour`, `src/tour.js`; CSRF on `POST`); Skip and Escape count as seen; **Tour** in the sidebar replays it. Staff on the status page get no tour. Steps: `TOUR_STEPS` in `public/app.js`.

| # | Who | Title | Text |
| --- | --- | --- | --- |
| 1 | admins | Today at a glance | The Overview shows what is up, what broke and what needs you. |
| 2 | admins | Issues to look at | Everything that needs a person, each with an owner and a status. |
| 3 | admins | Every site, watched | Checks run every five minutes. Run them now from here. |
| 4 | admins | Fixes waiting for you | Auto-fixes wait here until an owner approves them for live. |
| 5 | owners | People and roles | Change who can do what in every portal, from one place. |

A new feature: a step with `since: TOUR_VERSION + 1` and a bumped `TOUR_VERSION` (people who saw the tour get a mini
tour of only the new steps, once); `major: false` keeps it out of the full tour (put its text in Help). Staging resets
empty `tour_progress`, so test people start fresh; the tour's end-to-end spec covers the first visit, Skip, replay, the
mini tour after a version bump, a role step and the phone bottom card; other specs switch it off
(`localStorage['yondr-tour.off'] = '1'`).
