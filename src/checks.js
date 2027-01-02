// What yondr-ops watches. Adding a site is ONE line in GATE below (and, if it is a new Worker, one word in
// EXPECTED_INVENTORY). Everything else (state machine, alerts, dashboard) picks it up automatically.
//
// Every check has a stable `id` (used for its history, mutes and incidents: don't rename one casually).

export const ACCOUNT_ID = '3fac6c19097c5692e17198cffa818085';
export const AUTH_LOGIN = 'https://auth.overyondrdev.com/login';
export const DASHBOARD_URL = 'https://ops.overyondrdev.com';

// Launch switches. A portal that exists but isn't live yet has its checks written below with `launch: '<name>'`; they
// stay OFF (not fetched, not shown, never alerting) until its switch here is true. Flipping one is the whole change.
//   'tasks-staging'  staging-tasks.overyondrdev.com (Yondr Tasks' staging twin, deployed 10 Dec 2026). On since the host
//                    was listed in the Access Bypass app (owner's OK, 10 Dec 2026).
//   'tasks'          tasks.overyondrdev.com (Yondr Tasks). On at the owner's "ship it", with the first production deploy:
//                    before that the host has no Worker behind it, so gate:tasks and deep:tasks would page "site down".
//   'schedule-staging', 'schedule'  staging-schedule. / schedule.overyondrdev.com (Yondr Brand Schedule; owner's "fully set
//                    this up and get it running", 10 Dec 2026). Both deployed and in the Access Bypass app.
export const LAUNCHED = { 'tasks-staging': true, tasks: true, 'schedule-staging': true, schedule: true };
export const isLive = (c) => !c || !c.launch || LAUNCHED[c.launch] === true;

// ---------------------------------------------------------------------------------------------------------------
// 1. Signed-out gate checks (every 5 minutes). Each request is sent WITHOUT cookies and WITHOUT following redirects.
//    expect: 'login'           302 to https://auth.overyondrdev.com/login?...  (a 200 here = "site exposed")
//            { redirect: re }   a redirect whose Location matches re (cards uses its own /auth step; the Brand Schedule
//                               its own /signin page, which offers the Yondr Google sign-in and a guest email box)
//            { status: n }      exactly that status (a 200 where 401 is expected = "site exposed")
//    site: the name people see in alerts.
// ---------------------------------------------------------------------------------------------------------------
const ALL_GATE = [
  { id: 'gate:portal', site: 'Portal (overyondrdev.com)', url: 'https://overyondrdev.com/', expect: 'login' },
  { id: 'gate:www', site: 'Portal (www)', url: 'https://www.overyondrdev.com/', expect: 'login' },
  { id: 'gate:v1', site: 'Website V1', url: 'https://v1.overyondrdev.com/', expect: 'login' },
  { id: 'gate:v2', site: 'Website V2', url: 'https://v2.overyondrdev.com/', expect: 'login' },
  { id: 'gate:v3', site: 'Website V3', url: 'https://v3.overyondrdev.com/', expect: 'login' },
  { id: 'gate:ads', site: 'Ad library', url: 'https://ads.overyondrdev.com/', expect: 'login' },
  { id: 'gate:assets', site: 'Asset Library', url: 'https://assets.overyondrdev.com/', expect: 'login' },
  { id: 'gate:requests', site: 'Marketing requests', url: 'https://requests.overyondrdev.com/', expect: 'login' },
  // Staging twin (fictional data; test sign-in only with STAGING on). Signed out it must still demand the Yondr sign-in.
  { id: 'gate:staging-requests', site: 'Marketing requests (staging)', url: 'https://staging-requests.overyondrdev.com/', expect: 'login' },
  { id: 'gate:staging-ads', site: 'Ad library (staging)', url: 'https://staging-ads.overyondrdev.com/', expect: 'login' },
  { id: 'gate:staging-assets', site: 'Asset Library (staging)', url: 'https://staging-assets.overyondrdev.com/', expect: 'login' },
  { id: 'gate:staging-feedback', site: 'Feedback tool (staging)', url: 'https://staging-feedback.overyondrdev.com/admin', expect: 'login' },
  { id: 'gate:feedback-admin', site: 'Feedback admin', url: 'https://feedback.overyondrdev.com/admin', expect: 'login' },
  { id: 'gate:cards', site: 'Christmas cards', url: 'https://cards.overyondrdev.com/',
    expect: { redirect: /^(https:\/\/cards\.overyondrdev\.com)?\/auth(\b|\/|\?|$)/ } },
  // Staging twin (fictional data; test sign-in only with STAGING on). Signed out it must still demand the Yondr sign-in.
  { id: 'gate:staging-cards', site: 'Christmas cards (staging)', url: 'https://staging-cards.overyondrdev.com/',
    expect: { redirect: /^(https:\/\/staging-cards\.overyondrdev\.com)?\/auth(\b|\/|\?|$)/ } },
  { id: 'gate:auth', site: 'Sign-in page', url: 'https://auth.overyondrdev.com/login', expect: { status: 200 }, public: true },
  { id: 'gate:feedback-widget', site: 'Feedback widget', url: 'https://feedback.overyondrdev.com/widget.js', expect: { status: 200 }, public: true },
  { id: 'gate:feedback-api', site: 'Feedback API', url: 'https://feedback.overyondrdev.com/api/me', expect: { status: 401 } },
  // The people directory (yondr-auth, read by the shared picker): signed out it must never answer with names.
  { id: 'gate:auth-directory', site: 'People directory', url: 'https://auth.overyondrdev.com/api/people', expect: { status: 401 } },
  // Ops' own dashboard (its own Worker): signed out it must still demand the Yondr sign-in.
  { id: 'gate:ops', site: 'Yondr Ops', url: 'https://ops.overyondrdev.com/', expect: 'login' },
  // Yondr Tasks (tasks-portal): live since 11 Dec 2026 (LAUNCHED above).
  { id: 'gate:tasks', site: 'Yondr Tasks', url: 'https://tasks.overyondrdev.com/', expect: 'login', launch: 'tasks' },
  // Yondr Deck Builder (live since 20 Dec 2026): pages go to the sign-in, the API answers 401.
  { id: 'gate:builder', site: 'Deck Builder', url: 'https://builder.overyondrdev.com/', expect: 'login' },
  { id: 'gate:builder-api', site: 'Deck Builder API', url: 'https://builder.overyondrdev.com/api/me', expect: { status: 401 } },
  { id: 'gate:staging-tasks', site: 'Yondr Tasks (staging)', url: 'https://staging-tasks.overyondrdev.com/', expect: 'login', launch: 'tasks-staging' },
  // Yondr Brand Schedule (Overyondrdev/schedule): signed out, its pages send people to its own /signin page and its API
  // answers 401 (a 200 there = "site exposed").
  { id: 'gate:schedule', site: 'Brand Schedule', url: 'https://schedule.overyondrdev.com/',
    expect: { redirect: /^(https:\/\/schedule\.overyondrdev\.com)?\/signin\?return=/ }, launch: 'schedule' },
  { id: 'gate:schedule-api', site: 'Brand Schedule API', url: 'https://schedule.overyondrdev.com/api/schedule', expect: { status: 401 }, launch: 'schedule' },
  { id: 'gate:staging-schedule', site: 'Brand Schedule (staging)', url: 'https://staging-schedule.overyondrdev.com/',
    expect: { redirect: /^(https:\/\/staging-schedule\.overyondrdev\.com)?\/signin\?return=/ }, launch: 'schedule-staging' },
];
export const GATE = ALL_GATE.filter(isLive);

// Hosts that must be listed in the Access Bypass application (they check the Yondr sign-in themselves).
// Derived from GATE plus hosts that aren't fetched above.
export const ACCESS_BYPASS_APP = 'Yondr sites (Google sign-in)';
export const GATED_HOSTS = [...new Set([...GATE.map((c) => new URL(c.url).hostname), 'ops.overyondrdev.com'])];

// ---------------------------------------------------------------------------------------------------------------
// 2. overyondr.com must still be Squarespace until the cutover (owner sign-off). A change = warning.
// ---------------------------------------------------------------------------------------------------------------
export const PUBLIC_SITE = {
  id: 'public:overyondr.com', site: 'overyondr.com (public site)', url: 'https://overyondr.com/',
  location: /^https:\/\/www\.overyondr\.com\/?$/,
};

// ---------------------------------------------------------------------------------------------------------------
// 3. Cloudflare API checks (need the CF_API_TOKEN secret; skipped without it). `every` = minutes between runs.
// ---------------------------------------------------------------------------------------------------------------
// Workers deployed by Workers Builds: the latest build on the production branch must not have failed.
// (Pull-request preview builds are ignored: the website's PR preview build always fails by design.)
export const BUILDS = { every: 5, workers: [
  { worker: 'overyondr-website-v1', branch: 'main' },
  { worker: 'overyondr-website-v2', branch: 'main' },
  { worker: 'overyondr-website-v3', branch: 'main' },
  { worker: 'yondr-ad-portal', branch: 'main' },
  { worker: 'yondr-christmas-cards', branch: 'main' },
] };

// What should exist in the account (docs/OPERATIONS.md section 1). New or missing = warning.
export const EXPECTED_INVENTORY = { every: 60,
  workers: ['overyondr-website-v1', 'overyondr-website-v2', 'overyondr-website-v3', 'yondr-feedback', 'yondr-auth', 'yondr-ad-portal', 'yondr-asset-library', 'yondr-christmas-cards',
    'yondr-marketing-requests', 'yondr-marketing-requests-staging', 'yondr-christmas-cards-staging', 'yondr-ad-portal-staging', 'yondr-asset-library-staging', 'yondr-feedback-staging', 'yondr-ops',
    // Yondr Tasks (10 Dec 2026): the staging twin is deployed; yondr-tasks exists (secrets set) but is empty until "ship it".
    'yondr-tasks', 'yondr-tasks-staging',
    // Yondr Brand Schedule (10 Dec 2026).
    'yondr-schedule', 'yondr-schedule-staging',
    // Yondr Deck Builder (20 Dec 2026) and its staging twin (deployed 20 Dec 2026).
    'yondr-builder', 'yondr-builder-staging'],
  d1: ['yondr-feedback', 'yondr-ad-portal-db', 'yondr-asset-library', 'yondr-marketing-requests-db', 'yondr-christmas-cards', 'yondr-ops',
    'yondr-ops-restore-drill', 'yondr-marketing-requests-staging', 'yondr-christmas-cards-staging', 'yondr-ad-portal-db-staging', 'yondr-asset-library-staging', 'yondr-feedback-staging',
    'yondr-tasks', 'yondr-tasks-staging', 'yondr-schedule', 'yondr-schedule-staging', 'yondr-builder', 'yondr-builder-staging',
    // Yondr Tasks' end-to-end scratch database on staging (binding DB_E2E in env.staging; fictional data only).
    'yondr-tasks-staging-e2e',
    // The Yondr home's own small database (13 Dec 2026, V1 Worker binding HOME_DB): only tour_progress (who has seen
    // which version of the home tour, by login). Not in the nightly backups: nothing in it that can't be shown again.
    'yondr-home'],
  kv: ['yondr-feedback-screenshots', 'yondr-directory', 'yondr-feedback-screenshots-staging'],
  // yondr-v1-licensed-fonts: V1's private bucket for the licensed 205TF webfonts (font licence, 5 Dec 2026).
  r2: ['yondr-ad-portal-assets', 'yondr-asset-library', 'yondr-marketing-requests-files', 'yondr-brand-public', 'yondr-ops-backups',
    'yondr-marketing-requests-staging-files', 'yondr-ad-portal-assets-staging', 'yondr-asset-library-staging', 'yondr-v1-licensed-fonts',
    'yondr-tasks', 'yondr-tasks-staging', 'yondr-schedule', 'yondr-schedule-staging', 'yondr-builder', 'yondr-builder-staging'],
};

export const ACCESS = { every: 60 };

// The people directory (yondr-auth's KV `yondr-directory`, synced 4 times a day; src/directory.js). Read through the
// read-only-by-code DIRECTORY binding. No successful sync for staleHours = warning.
export const DIRECTORY = { every: 60, staleHours: 13 };

// Usage against the account's Workers plan (README "Usage checks"). Warning at 70 %, high at 90 %.
// The plan: the owner's setting `cloudflare_plan` (auto | free | paid); auto = detected from the account's Workers
// settings (`default_usage_model`: standard/unbound = Workers Paid), cached planCacheMinutes in cf_cache; if that
// lookup fails, the last known answer, else Free (the strict limits).
//   free   daily limits (UTC day): past 100 % requests start failing until midnight UTC.
//   paid   the amounts included each month (UTC calendar month so far; the billing month starts on the subscription
//          day, which the API doesn't tell us) and in storage: past 100 % usage is billed per use, nothing fails.
//          Workers AI keeps its daily 10,000 free neurons on both plans. Source: developers.cloudflare.com
//          workers/platform/pricing and d1/platform/pricing (checked 8 Dec 2026).
export const USAGE = { every: 60, warnAt: 0.7, highAt: 0.9, planCacheMinutes: 60, limits: {
  workers_requests: { label: 'Workers requests', limit: 100_000 },
  d1_rows_read: { label: 'D1 rows read', limit: 5_000_000 },
  d1_rows_written: { label: 'D1 rows written', limit: 100_000 },
  ai_neurons: { label: 'Workers AI neurons', limit: 10_000 },
}, paid: {
  workers_requests: { label: 'Workers requests', limit: 10_000_000, period: 'month' },
  d1_rows_read: { label: 'D1 rows read', limit: 25_000_000_000, period: 'month' },
  d1_rows_written: { label: 'D1 rows written', limit: 50_000_000, period: 'month' },
  d1_storage: { label: 'D1 storage', limit: 5_000_000_000, period: 'stored', unit: 'bytes' },
  ai_neurons: { label: 'Workers AI neurons', limit: 10_000, period: 'day' },
} };

// ---------------------------------------------------------------------------------------------------------------
// 4. Repositories the auto-fix log may refer to, and revert PRs may be opened in.
// ---------------------------------------------------------------------------------------------------------------
export const ALLOWED_REPOS = [
  'Overyondrdev/overyondr-website-v1', 'Overyondrdev/overyondr-website-v2', 'Overyondrdev/yondr-feedback',
  'Overyondrdev/digital-ads-portal', 'Overyondrdev/christmass-cards', 'Overyondrdev/marketing-request-portal',
  'Overyondrdev/asset-library', 'Overyondrdev/yondr-ops',
];

// ---------------------------------------------------------------------------------------------------------------
// 5. Auto-fix (README "Auto-fix"). Which repository fixes a feedback project, and how a merged fix is verified.
// ---------------------------------------------------------------------------------------------------------------
// Feedback `project` (as the widget sends it) -> repository. A project not listed here always goes to a person.
export const PROJECT_REPOS = {
  v1: 'Overyondrdev/overyondr-website-v1',
  portal: 'Overyondrdev/overyondr-website-v1',
  v2: 'Overyondrdev/overyondr-website-v2',
  ads: 'Overyondrdev/digital-ads-portal',
  assets: 'Overyondrdev/asset-library',
  requests: 'Overyondrdev/marketing-request-portal',
  cards: 'Overyondrdev/christmass-cards',
  feedback: 'Overyondrdev/yondr-feedback',
  ops: 'Overyondrdev/yondr-ops',
};
// "Still valid?" only (src/validity.js; 25 Dec 2026): every feedback project whose code lives in a repository, so the check
// can read its history. Reading only, with GITHUB_TOKEN (these extra repositories are public). Being listed here does
// NOT give a project an auto-fix builder or triage: that is PROJECT_REPOS above.
export const VALIDITY_REPOS = {
  ...PROJECT_REPOS,
  tasks: 'Overyondrdev/tasks-portal',
  builder: 'Overyondrdev/builder',
  schedule: 'Overyondrdev/schedule',
  v3: 'Overyondrdev/overyondr-website-v3',
};
// Per repository (README "Auto-fix" → "Adding a repository"):
//   workflow  true    it has the auto-fix workflows (.github/workflows/autofix*.yml);
//             'main'  only once .github/workflows/autofix.yml is on its main branch (read from GitHub, remembered for
//                     an hour: src/builders.js). Until the owner merges the workflow PR, bugs and Implement requests go to
//                     a person ("Send it to the team"), exactly as without a builder;
//             false   never (Ops itself: a builder must not change the monitoring and approval system that watches it).
//   worker    the Worker whose deploy of the fix is watched; deploy: how a merge goes live:
//             'builds'      Workers Builds builds main on merge: Ops waits for the production build of the merge commit;
//             'deployment'  deployed by hand (`npm run deploy`) or by Workers Builds: Ops waits for the Worker's first
//                           deployment after the merge (it can't tell the commit) and never verifies a fix before it,
//                           reminding the owners (autofix_deploy_needed) every 24 hours while it waits.
//   live      the site people use; gates: the GATE and DEEP checks that must stay fine for AUTOFIX.verifyMinutes after
//             the fix is live, or it is reverted automatically.
//   staging   the portal's staging twin: its normal process is staging first, so the owner confirms they tried the
//             fix's branch there (`npm run deploy:staging`) before Approve and publish (src/approval.js).
export const AUTOFIX_TARGETS = {
  'Overyondrdev/overyondr-website-v1': { workflow: true, worker: 'overyondr-website-v1', deploy: 'builds', live: 'https://v1.overyondrdev.com', gates: ['gate:portal', 'gate:www', 'gate:v1'] },
  'Overyondrdev/overyondr-website-v2': { workflow: true, worker: 'overyondr-website-v2', deploy: 'builds', live: 'https://v2.overyondrdev.com', gates: ['gate:v2'] },
  'Overyondrdev/digital-ads-portal': { workflow: 'main', worker: 'yondr-ad-portal', deploy: 'builds', live: 'https://ads.overyondrdev.com',
    gates: ['gate:ads', 'deep:ads'], staging: 'https://staging-ads.overyondrdev.com' },
  'Overyondrdev/asset-library': { workflow: 'main', worker: 'yondr-asset-library', deploy: 'deployment', live: 'https://assets.overyondrdev.com',
    gates: ['gate:assets', 'deep:assets'], staging: 'https://staging-assets.overyondrdev.com' },
  'Overyondrdev/christmass-cards': { workflow: 'main', worker: 'yondr-christmas-cards', deploy: 'builds', live: 'https://cards.overyondrdev.com',
    gates: ['gate:cards', 'deep:cards'], staging: 'https://staging-cards.overyondrdev.com' },
  'Overyondrdev/marketing-request-portal': { workflow: 'main', worker: 'yondr-marketing-requests', deploy: 'deployment', live: 'https://requests.overyondrdev.com',
    gates: ['gate:requests', 'deep:requests'], staging: 'https://staging-requests.overyondrdev.com' },
  'Overyondrdev/yondr-feedback': { workflow: 'main', worker: 'yondr-feedback', deploy: 'deployment', live: 'https://feedback.overyondrdev.com/admin',
    gates: ['gate:feedback-admin', 'gate:feedback-widget', 'gate:feedback-api', 'deep:feedback'], staging: 'https://staging-feedback.overyondrdev.com/admin' },
  'Overyondrdev/yondr-ops': { workflow: false, worker: null, gates: [] },
};
// What the automatic builder may never change, in plain words, per repository with the workflows (the FORBIDDEN lists
// in its autofix.yml / autofix-guard.yml, which enforce it). The owner's Implement check (src/implement.js) tells the
// owner when a request needs one of these, and offers to send it to the team instead.
const PORTAL_FORBIDDEN = 'role changes from Ops, staging and its fictional people, the database schema and migrations, scripts/, ' +
  'end-to-end tests, Cloudflare/Wrangler config, GitHub workflows, dependencies (package.json), CLAUDE.md, and the tests of those areas';
export const FORBIDDEN_AREAS = {
  'Overyondrdev/overyondr-website-v1': 'sign-in (auth/, any session check), the Worker and its routing (src/worker/), Cloudflare/Wrangler config, ' +
    'GitHub workflows, dependencies (package.json), scripts/, migrations, security headers and redirects (public/_headers, public/_redirects), ' +
    'the self-hosted Squarespace CSS, the Astro config, CLAUDE.md',
  'Overyondrdev/overyondr-website-v2': 'sign-in and the Worker (worker/, any session check), Cloudflare/Wrangler config, GitHub workflows, ' +
    'dependencies (package.json), scripts/, migrations, security headers and redirects (public/_headers, public/_redirects), ' +
    'TypeScript/Prettier/Astro config, CLAUDE.md',
  'Overyondrdev/digital-ads-portal': 'sign-in (src/auth.ts, the session check), who can do what (src/roles.ts), seed data, TypeScript config, ' + PORTAL_FORBIDDEN,
  'Overyondrdev/asset-library': 'sign-in, routing and the CSP (src/index.js, src/auth.js, the session check), the CSRF rule (src/http.js), ' +
    'the stored-file sandbox (src/files.js), the Cloudflare Images cost cap (src/render.js, src/usage.js, src/settings.js), ' + PORTAL_FORBIDDEN,
  'Overyondrdev/christmass-cards': 'sign-in and its public pages (src/index.js, src/auth.js, the session check), the health check for Ops, ' +
    'the address spreadsheet template (scripts/), ' + PORTAL_FORBIDDEN,
  'Overyondrdev/marketing-request-portal': 'sign-in and the route gate (src/index.ts, src/lib/access.ts, the session check), the CSRF rule ' +
    '(src/lib/http.ts), permissions and roles (public/js/shared/workflow.js, src/lib/users.ts), the health check for Ops, generated types, ' +
    'Prettier/TypeScript/Vitest config, ' + PORTAL_FORBIDDEN,
  'Overyondrdev/yondr-feedback': 'sign-in, routing and security headers (src/index.js, src/auth.js, the session check), CORS and CSRF ' +
    '(src/http.js), everything that talks to Ops or carries owner decisions (src/ops.js, src/opsync.js, src/decisions.js, src/decide.js), ' +
    'the redaction of browser errors (src/client-errors.js), ' + PORTAL_FORBIDDEN,
};
// Friendly names for the owner (src/implement.js).
export const REPO_NAMES = {
  'Overyondrdev/overyondr-website-v1': 'the website (V1 and the Dev Portal)', 'Overyondrdev/overyondr-website-v2': 'the website V2',
  'Overyondrdev/digital-ads-portal': 'the ad library', 'Overyondrdev/asset-library': 'the Asset Library', 'Overyondrdev/christmass-cards': 'Christmas cards',
  'Overyondrdev/marketing-request-portal': 'Marketing requests', 'Overyondrdev/yondr-feedback': 'the feedback tool', 'Overyondrdev/yondr-ops': 'Yondr Ops',
};
export const AUTOFIX = {
  verifyMinutes: 15,        // a live fix must stay clean this long before it counts as verified
  buildWaitMinutes: 45,     // no production build of the fix after this long = deploy not confirmed (site checks only)
  engineTimeoutMinutes: 180, // an issue with no pull request after this long = the engine gave up
  hardCapPerHour: 10,       // absolute ceiling on issues per hour, critical ones included
  perRun: 3,                // issues opened per 5-minute run at most (subrequest budget)
  watchPerRun: 6,           // pull requests / builds looked up per run at most
  maxAttempts: 3,           // failed attempts to open an issue before giving up
};

/** Every check id the dashboard should show, with its label (Cloudflare ones appear once they've run). */
export function staticChecks() {
  return [
    ...GATE.map((c) => ({ id: c.id, site: c.site, kind: 'gate', url: c.url })),
    { id: PUBLIC_SITE.id, site: PUBLIC_SITE.site, kind: 'public', url: PUBLIC_SITE.url },
  ];
}

// ---------------------------------------------------------------------------------------------------------------
// 6. Workers (Overview, Errors, Deploys, rollback). gates: the GATE checks that show whether the Worker's site works;
//    a deploy that makes one of them fail is a regression (src/deploys.js). Same names as EXPECTED_INVENTORY.workers.
// ---------------------------------------------------------------------------------------------------------------
const ALL_WORKERS = [
  { worker: 'overyondr-website-v1', label: 'Website (portal, V1)', gates: ['gate:portal', 'gate:www', 'gate:v1'] },
  { worker: 'overyondr-website-v2', label: 'Website V2', gates: ['gate:v2'] },
  // V3: a design concept (Website Review; no auto-fix builder, so no PROJECT_REPOS entry: its feedback goes to a person).
  { worker: 'overyondr-website-v3', label: 'Website V3', gates: ['gate:v3'] },
  { worker: 'yondr-feedback', label: 'Feedback tool', gates: ['gate:feedback-admin', 'gate:feedback-widget', 'gate:feedback-api'] },
  { worker: 'yondr-auth', label: 'Sign-in', gates: ['gate:auth', 'gate:auth-directory'] },
  { worker: 'yondr-ad-portal', label: 'Ad library', gates: ['gate:ads'] },
  { worker: 'yondr-asset-library', label: 'Asset Library', gates: ['gate:assets'] },
  { worker: 'yondr-christmas-cards', label: 'Christmas cards', gates: ['gate:cards'] },
  { worker: 'yondr-marketing-requests', label: 'Marketing requests', gates: ['gate:requests'] },
  // Staging twins (fictional data): checked and shown, never paged (staging: true).
  { worker: 'yondr-marketing-requests-staging', label: 'Marketing requests (staging)', gates: ['gate:staging-requests'], staging: true },
  { worker: 'yondr-christmas-cards-staging', label: 'Christmas cards (staging)', gates: ['gate:staging-cards'], staging: true },
  { worker: 'yondr-ad-portal-staging', label: 'Ad library (staging)', gates: ['gate:staging-ads'], staging: true },
  { worker: 'yondr-asset-library-staging', label: 'Asset Library (staging)', gates: ['gate:staging-assets'], staging: true },
  { worker: 'yondr-feedback-staging', label: 'Feedback tool (staging)', gates: ['gate:staging-feedback'], staging: true },
  { worker: 'yondr-ops', label: 'Yondr Ops', gates: ['gate:ops'] },
  // Yondr Tasks: live since 11 Dec 2026 (LAUNCHED). The staging twin is checked and shown, never paged.
  { worker: 'yondr-tasks', label: 'Yondr Tasks', gates: ['gate:tasks'], launch: 'tasks' },
  { worker: 'yondr-tasks-staging', label: 'Yondr Tasks (staging)', gates: ['gate:staging-tasks'], staging: true, launch: 'tasks-staging' },
  { worker: 'yondr-schedule', label: 'Brand Schedule', gates: ['gate:schedule', 'gate:schedule-api'], launch: 'schedule' },
  { worker: 'yondr-builder', label: 'Deck Builder', gates: ['gate:builder', 'gate:builder-api'] },
  { worker: 'yondr-schedule-staging', label: 'Brand Schedule (staging)', gates: ['gate:staging-schedule'], staging: true, launch: 'schedule-staging' },
];
export const WORKERS = ALL_WORKERS.filter(isLive);
export const workerOf = (name) => WORKERS.find((w) => w.worker === name) || null;
/** Staging twins hold fictional data: their checks run and show on the dashboard, but never page anyone. */
export const isStagingWorker = (name) => /-staging$/.test(String(name || '')) || !!(workerOf(name) || {}).staging;
export const isStagingCheck = (id) => /^gate:staging-/.test(String(id || ''));

// ---------------------------------------------------------------------------------------------------------------
// 7. Deep health checks (src/deep.js, every 5 minutes): the signed-out gate checks only prove the sign-in redirect;
//    these prove the portal's DATABASE answers. Fine = an answer within timeoutMs (one retry after 1.5 s).
//    kind 'endpoint': a token-only read endpoint of the portal (GET, header X-Ops-Token = env[token]); without the
//                     secret it shows "not checked" and never alerts.
//                     With `binding`, the request goes over that service binding instead of the internet
//                     (deep:feedback: the FEEDBACK binding and OPS_INGEST_TOKEN, as the auto-fix run's calls).
//                     `notifyInfo`: the result also shows how long the auto-fix run's POST /api/ops/notify took
//                     (information only, never the alert: until 9 Dec 2026 that call WAS the check, and its
//                     cold-start time tripped it).
//    kind 'd1':       a `SELECT 1` through Ops' own read-only binding of the portal's D1 database (src/readonly.js).
// A failure = site_down (high). Staging is not listed here.
// ---------------------------------------------------------------------------------------------------------------
export const DEEP = { every: 5, timeoutMs: 5000, staleMinutes: 15, checks: [
  { id: 'deep:assets', site: 'Asset Library (database via the Worker)', kind: 'endpoint', url: 'https://assets.overyondrdev.com/api/ops/usage', token: 'ASSETS_OPS_READ_TOKEN' },
  // GET /api/ops/health: token-only, one read of the main table, { ok, db_ms } only (each repository's README "Sign-in").
  { id: 'deep:ads', site: 'Ad library (database via the Worker)', kind: 'endpoint', url: 'https://ads.overyondrdev.com/api/ops/health', token: 'ADS_OPS_HEALTH_TOKEN' },
  { id: 'deep:requests', site: 'Marketing requests (database via the Worker)', kind: 'endpoint', url: 'https://requests.overyondrdev.com/api/ops/health', token: 'REQUESTS_OPS_HEALTH_TOKEN' },
  { id: 'deep:cards', site: 'Christmas cards (database via the Worker)', kind: 'endpoint', url: 'https://cards.overyondrdev.com/api/ops/health', token: 'CARDS_OPS_HEALTH_TOKEN' },
  // GET /api/ops/health of the feedback tool: token-only, one read of `feedback`, { ok, db_ms } only.
  { id: 'deep:feedback', site: 'Feedback tool (database via the Worker)', kind: 'endpoint', url: 'https://feedback.overyondrdev.com/api/ops/health',
    token: 'OPS_INGEST_TOKEN', binding: 'FEEDBACK', notifyInfo: true },
  { id: 'db:yondr-feedback', site: 'Feedback tool database', kind: 'd1', binding: 'FEEDBACK_DB' },
  { id: 'db:yondr-ad-portal-db', site: 'Ad library database', kind: 'd1', binding: 'ADS_DB' },
  { id: 'db:yondr-asset-library', site: 'Asset Library database', kind: 'd1', binding: 'ASSETS_DB' },
  { id: 'db:yondr-marketing-requests-db', site: 'Marketing requests database', kind: 'd1', binding: 'REQUESTS_DB' },
  { id: 'db:yondr-christmas-cards', site: 'Christmas cards database', kind: 'd1', binding: 'CARDS_DB' },
  // GET /api/ops/health of Yondr Tasks: token-only, one `SELECT 1`, { ok, db_ms } only. Live since 11 Dec 2026 (LAUNCHED).
  { id: 'deep:tasks', site: 'Yondr Tasks (database via the Worker)', kind: 'endpoint', url: 'https://tasks.overyondrdev.com/api/ops/health', token: 'TASKS_OPS_HEALTH_TOKEN', launch: 'tasks' },
  // GET /api/ops/health of the Brand Schedule: token-only, one read of `tasks`, { ok, db_ms } only.
  { id: 'deep:schedule', site: 'Brand Schedule (database via the Worker)', kind: 'endpoint', url: 'https://schedule.overyondrdev.com/api/ops/health', token: 'SCHEDULE_OPS_HEALTH_TOKEN', launch: 'schedule' },
].filter(isLive) };

// Server errors per Worker (src/errors.js, every 5 minutes with CF_API_TOKEN). "Server errors" = responses with a 5xx
// status (Workers Observability, handled 500s included) or failed invocations (Workers analytics), whichever is more.
// Over the last `windowMinutes` it alerts (error_rate) when:
//   - quietMin or more server errors, whatever the traffic (quiet sites: 2 errors in 5 requests is people seeing errors);
//   - a new server error in each of two consecutive runs;
//   - with at least `minRequests` requests, an error rate above warnPct (busy sites).
// Severity: high when the rate is above highPct, else warning. Staging Workers are checked but never page anyone.
// obsLimit: 5xx events read per run at most (more still alerts; the count then says "at least").
export const ERRORS = { every: 5, windowMinutes: 15, minRequests: 20, warnPct: 2, highPct: 10, quietMin: 2, obsLimit: 500, keepDays: 8 };
// Browser errors reported by the feedback widget: more than `client_errors_threshold` (setting, default 20) in this
// many minutes for one project = client_errors_spike (at most one alert per project per hour).
export const CLIENT_ERRORS = { windowMinutes: 15, realertMinutes: 60, maxSamples: 10 };

// Deploy watch (src/deploys.js): every new deployment is compared with the hour before it for 15 minutes.
export const DEPLOY_WATCH = { watchMinutes: 15, baselineMinutes: 60, minRequests: 20, maxNewDeployAgeMinutes: 60,
  // worse = error rate after > max(floorPct, 2 × before + 1 point), with at least minRequests after the deploy
  floorPct: 2 };

// Secrets each Worker needs (names only; Overview "setup gaps", read with GET .../workers/scripts/<name>/settings).
export const EXPECTED_SECRETS = {
  'yondr-ops': ['CF_API_TOKEN', 'CF_DEPLOY_TOKEN', 'GITHUB_TOKEN', 'OPS_INGEST_TOKEN', 'RESEND_API_KEY', 'ASSETS_OPS_READ_TOKEN',
    'ADS_OPS_HEALTH_TOKEN', 'REQUESTS_OPS_HEALTH_TOKEN', 'CARDS_OPS_HEALTH_TOKEN', 'TASKS_OPS_HEALTH_TOKEN', 'SCHEDULE_OPS_HEALTH_TOKEN'],
  // Each the same random value as its pair in yondr-ops (ASSETS_OPS_READ_TOKEN, ADS_/REQUESTS_/CARDS_OPS_HEALTH_TOKEN):
  // the deep checks deep:assets, deep:ads, deep:requests, deep:cards (README "Deep health checks").
  'yondr-asset-library': ['OPS_READ_TOKEN'],
  'yondr-ad-portal': ['OPS_HEALTH_TOKEN'],
  'yondr-marketing-requests': ['OPS_HEALTH_TOKEN'],
  'yondr-feedback': ['OPS_INGEST_TOKEN'],
  'yondr-christmas-cards': ['RESEND_API_KEY', 'OPS_HEALTH_TOKEN'],
  'yondr-marketing-requests-staging': ['STAGING_TEST_PRIVATE_JWK'],
  'yondr-christmas-cards-staging': ['STAGING_TEST_PRIVATE_JWK', 'STAGING_OWNER_EMAILS'],
  'yondr-ad-portal-staging': ['STAGING_TEST_PRIVATE_JWK'],
  'yondr-asset-library-staging': ['STAGING_TEST_PRIVATE_JWK'],
  'yondr-feedback-staging': ['STAGING_TEST_PRIVATE_JWK', 'STAGING_OWNER_EMAILS'],
  // Yondr Tasks: OPS_HEALTH_TOKEN = TASKS_OPS_HEALTH_TOKEN (set 10 Dec 2026); OWNER_EMAILS is set at "ship it".
  'yondr-tasks': ['OPS_HEALTH_TOKEN'],
  'yondr-tasks-staging': ['STAGING_TEST_PRIVATE_JWK', 'OWNER_EMAILS'],
  // Brand Schedule: OPS_HEALTH_TOKEN = SCHEDULE_OPS_HEALTH_TOKEN (set 10 Dec 2026); OWNER_EMAILS and ACCESS_EMAILS by the hub.
  'yondr-schedule': ['OWNER_EMAILS', 'ACCESS_EMAILS', 'OPS_HEALTH_TOKEN'],
  'yondr-schedule-staging': ['STAGING_TEST_PRIVATE_JWK', 'OWNER_EMAILS'],
  // Yondr Deck Builder: owners (set 20 Dec 2026). OPS_HEALTH_TOKEN comes with its deep check.
  'yondr-builder': ['OWNER_EMAILS'],
};

// Cloudflare Access seats (daily): any seat in use means someone signs in through Access instead of the Yondr sign-in.
export const ACCESS_SEATS = { every: 1440 };

// Tools whose people & roles ops shows (People & permissions). Only feedback/ops roles are editable from ops.
export const TOOLS = {
  feedback: { label: 'Feedback tool & Ops', manage: 'https://feedback.overyondrdev.com/admin#people' },
  ads: { label: 'Ad library', manage: 'https://ads.overyondrdev.com/' },
  requests: { label: 'Marketing requests', manage: 'https://requests.overyondrdev.com/' },
  cards: { label: 'Christmas cards', manage: 'https://cards.overyondrdev.com/' },
};
