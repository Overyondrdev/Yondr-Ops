// Usage page (src/usage.js): numbers from the other tools' databases (fake D1s with their real table shapes), read
// only, no personal data in the result; snapshots; the API (admins read, owners refresh, rate limit, CSRF).
import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/index.js';
import { resetSchemaCache } from '../src/schema.js';
import { computeUsage, percentile, snapshotUsage, spread, stageDurations, toWeeks, weekKeys, weekStart } from '../src/usage.js';
import { ADMIN, OWNER, callWorker, fakeD1, makeEnv } from './helpers.js';

const NOW = Date.parse('2026-12-03T12:00:00Z'); // a Thursday
const iso = (daysAgo, h = 0) => new Date(NOW - daysAgo * 86_400_000 + h * 3_600_000).toISOString();
const PERSON = 'dee.new@overyondr.com';

// Shapes from marketing-request-portal migrations/0001_init.sql (only the columns that matter here, plus PII columns).
function requestsDb() {
  const db = fakeD1();
  db.sqlite.exec(`CREATE TABLE requests (id INTEGER PRIMARY KEY AUTOINCREMENT, type_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'draft',
      requester_email TEXT NOT NULL, created_at TEXT NOT NULL, submitted_at TEXT, completed_at TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, request_id INTEGER NOT NULL, actor_email TEXT NOT NULL, action TEXT NOT NULL,
      from_status TEXT, to_status TEXT, detail TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);`);
  const req = db.sqlite.prepare('INSERT INTO requests (type_id, title, status, requester_email, created_at, submitted_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id');
  const ev = db.sqlite.prepare('INSERT INTO events (request_id, actor_email, action, from_status, to_status, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  // 1: delivered paid ads: approval 1 day, queue 2 days, production 3 days, review 1 day.
  const a = req.get('paid_ads', 'Secret launch campaign', 'completed', PERSON, iso(20), iso(20), iso(13)).id;
  ev.run(a, PERSON, 'created', null, 'draft', iso(20)); ev.run(a, PERSON, 'submit', 'draft', 'pending_approval', iso(20));
  ev.run(a, PERSON, 'approve', 'pending_approval', 'approved', iso(19)); ev.run(a, PERSON, 'assign', 'approved', 'approved', iso(18));
  ev.run(a, PERSON, 'start', 'approved', 'in_progress', iso(17)); ev.run(a, PERSON, 'deliver', 'in_progress', 'in_review', iso(14));
  ev.run(a, PERSON, 'accept', 'in_review', 'completed', iso(13));
  // 2: waiting for approval for 5 days.
  const b = req.get('blog_article', 'Board memo', 'pending_approval', PERSON, iso(5), iso(5), null).id;
  ev.run(b, PERSON, 'created', null, 'draft', iso(5)); ev.run(b, PERSON, 'submit', 'draft', 'pending_approval', iso(5));
  // 3: approved, in the queue for 2 days (approval took 3 hours).
  const c = req.get('paid_ads', 'Another title', 'approved', PERSON, iso(3), iso(3), null).id;
  ev.run(c, PERSON, 'submit', 'draft', 'pending_approval', iso(3)); ev.run(c, PERSON, 'approve', 'pending_approval', 'approved', iso(3, 3));
  req.get('web_page', 'Draft only', 'draft', PERSON, iso(1), null, null);
  return db;
}
function adsDb() {
  const db = fakeD1();
  db.sqlite.exec(`CREATE TABLE ad_sets (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE ads (id TEXT PRIMARY KEY, set_id TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'in_review', uploaded_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE reviews (ad_id TEXT NOT NULL, email TEXT NOT NULL, value INTEGER NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (ad_id, email));
    CREATE TABLE copy_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, set_id TEXT NOT NULL, copy TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL);`);
  db.sqlite.prepare('INSERT INTO ad_sets VALUES (?, ?, ?, ?, ?)').run('harvard', 'Client campaign', PERSON, iso(10), iso(2));
  const ad = db.sqlite.prepare('INSERT INTO ads VALUES (?, ?, ?, ?, ?, ?, ?)');
  ad.run('a1', 'harvard', 'Ad one', 'approved', PERSON, iso(10), iso(9)); ad.run('a2', 'harvard', 'Ad two', 'in_review', PERSON, iso(4), iso(4));
  db.sqlite.prepare('INSERT INTO reviews VALUES (?, ?, ?, ?)').run('a1', PERSON, 1, iso(9));
  db.sqlite.prepare('INSERT INTO copy_versions (set_id, copy, created_by, created_at) VALUES (?, ?, ?, ?)').run('harvard', '{}', PERSON, iso(2));
  return db;
}
function assetsDb() {
  const db = fakeD1();
  db.sqlite.exec(`CREATE TABLE assets (id TEXT PRIMARY KEY, type TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', created_by TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, submitted_at TEXT, published_at TEXT);
    CREATE TABLE asset_versions (id TEXT PRIMARY KEY, asset_id TEXT NOT NULL, original_name TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE downloads (id INTEGER PRIMARY KEY AUTOINCREMENT, asset_id TEXT NOT NULL, email TEXT NOT NULL, kind TEXT NOT NULL, at TEXT NOT NULL);`);
  const a = db.sqlite.prepare('INSERT INTO assets VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  a.run('x1', 'logo', 'Wordmark', 'published', PERSON, iso(30), iso(28), iso(29), iso(28));
  a.run('x2', 'photo', 'Client office photo', 'review', PERSON, iso(6), iso(6), iso(6), null);
  db.sqlite.prepare('INSERT INTO asset_versions VALUES (?, ?, ?, ?, ?)').run('v1', 'x2', 'client-office.jpg', PERSON, iso(6));
  const d = db.sqlite.prepare('INSERT INTO downloads (asset_id, email, kind, at) VALUES (?, ?, ?, ?)');
  d.run('x1', PERSON, 'original', iso(1)); d.run('x1', PERSON, 'preset', iso(2));
  return db;
}
function feedbackDb() {
  const db = fakeD1();
  db.sqlite.exec(`CREATE TABLE admins (email TEXT PRIMARY KEY, role TEXT NOT NULL DEFAULT 'admin', added_by TEXT, added_at TEXT NOT NULL);
    CREATE TABLE feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, author_email TEXT NOT NULL, site TEXT NOT NULL,
      url TEXT NOT NULL DEFAULT '', path TEXT NOT NULL DEFAULT '/', type TEXT NOT NULL, priority TEXT NOT NULL DEFAULT 'normal', status TEXT NOT NULL DEFAULT 'new',
      title TEXT, message TEXT NOT NULL, project TEXT);
    CREATE TABLE activity (id INTEGER PRIMARY KEY AUTOINCREMENT, feedback_id INTEGER, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);`);
  db.sqlite.prepare("INSERT INTO admins VALUES (?, 'owner', NULL, 'x'), (?, 'admin', NULL, 'x')").run(OWNER, ADMIN);
  const f = db.sqlite.prepare('INSERT INTO feedback (created_at, updated_at, author_email, site, project, type, status, message) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id');
  const act = db.sqlite.prepare('INSERT INTO activity (feedback_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)');
  const one = f.get(iso(8), iso(8), PERSON, 'v2', 'v2', 'idea', 'done', 'A private message').id;
  act.run(one, PERSON, 'created', '{}', iso(8)); act.run(one, PERSON, 'updated', '{}', iso(8, 1)); // the author's own edit is not a response
  act.run(one, ADMIN, 'commented', '{}', iso(8, 4)); act.run(one, ADMIN, 'updated', JSON.stringify({ status: { from: 'new', to: 'done' } }), iso(6));
  f.get(iso(2), iso(2), PERSON, 'requests', 'requests', 'bug', 'new', 'Another private message');
  return db;
}
function cardsDb(retired = false) {
  const db = fakeD1();
  db.sqlite.exec(`CREATE TABLE clients (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, added_by TEXT NOT NULL, name TEXT NOT NULL, line1 TEXT NOT NULL, status TEXT NOT NULL);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
  const c = db.sqlite.prepare('INSERT INTO clients (created_at, added_by, name, line1, status) VALUES (?, ?, ?, ?, ?)');
  c.run(iso(3), PERSON, 'Client Person', '1 Client Street', 'verified'); c.run(iso(3), PERSON, 'Other Client', '2 Client Road', 'verified');
  c.run(iso(1), PERSON, 'Third Client', '3 Client Lane', 'needs_review'); c.run(iso(1), PERSON, 'Fourth Client', '4 Client Way', 'unverified');
  c.run(iso(1), PERSON, 'Fifth Client', '5 Client Close', 'reviewed'); c.run(iso(1), PERSON, 'Sixth Client', '6 Client Court', 'reviewed');
  if (retired) db.sqlite.prepare("INSERT INTO settings VALUES ('card_retired', '1')").run();
  return db;
}
function usageEnv(extra = {}) {
  return makeEnv({ REQUESTS_DB: requestsDb(), ADS_DB: adsDb(), ASSETS_DB: assetsDb(), FEEDBACK_DB: feedbackDb(), CARDS_DB: cardsDb(), ...extra });
}

test('weeks: Monday buckets, 12 of them, ending this week', () => {
  assert.equal(new Date(weekStart(NOW)).toISOString(), '2026-11-30T00:00:00.000Z');
  const keys = weekKeys(NOW);
  assert.equal(keys.length, 12);
  assert.equal(keys[11], '2026-11-30');
  assert.equal(keys[0], '2026-09-14');
  const w = toWeeks([{ d: '2026-12-01', n: 2 }, { d: '2026-11-29', n: 1 }, { d: '2020-01-01', n: 9 }], NOW);
  assert.deepEqual(w.slice(-2), [{ week: '2026-11-23', n: 1 }, { week: '2026-11-30', n: 2 }]);
  assert.equal(w.reduce((s, x) => s + x.n, 0), 3);
});

test('percentiles and spread', () => {
  assert.equal(percentile([], 50), null);
  assert.equal(percentile([5, 1, 3], 50), 3);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9);
  assert.deepEqual(spread([3_600_000, 7_200_000]), { n: 2, median_h: 1, p90_h: 2 });
});

test('stage durations: finished stays vs. waiting now, same-status events ignored', () => {
  const ev = [
    { request_id: 1, to_status: 'pending_approval', created_at: iso(10) }, { request_id: 1, to_status: 'approved', created_at: iso(9) },
    { request_id: 1, to_status: 'approved', created_at: iso(8) }, { request_id: 1, to_status: 'in_progress', created_at: iso(7) },
    { request_id: 2, to_status: 'pending_approval', created_at: iso(2) },
  ];
  const s = Object.fromEntries(stageDurations(ev, NOW).map((x) => [x.status, x]));
  assert.equal(s.pending_approval.median_h, 24);
  assert.equal(s.pending_approval.waiting_now, 1);
  assert.equal(s.pending_approval.oldest_waiting_h, 48);
  assert.equal(s.approved.median_h, 48); // the "assign" event in between doesn't split the stay
  assert.equal(s.in_progress.n, 0);
  assert.equal(s.in_progress.waiting_now, 1);
});

test('computeUsage: every portal, counts and durations only (no names, emails, titles or client data)', async () => {
  const u = await computeUsage(usageEnv(), NOW);
  const r = u.requests;
  assert.equal(r.submitted_per_week.reduce((s, x) => s + x.n, 0), 3);
  assert.deepEqual(r.open_by_status.map((x) => x.status), ['pending_approval', 'approved']);
  const stage = Object.fromEntries(r.stages.map((x) => [x.status, x]));
  assert.equal(stage.pending_approval.n, 2); // 24 h and 3 h
  assert.equal(stage.pending_approval.median_h, 3);
  assert.equal(stage.pending_approval.p90_h, 24);
  assert.equal(stage.pending_approval.oldest_waiting_h, 120);
  assert.equal(stage.in_progress.median_h, 72);
  assert.equal(stage.approved.waiting_now, 1);
  assert.equal(r.by_type[0].label, 'Paid ads');
  assert.equal(r.by_type[0].submitted_12w, 2);
  assert.equal(r.by_type[0].cycle.median_h, 168);

  assert.equal(u.ads.reviews_pending, 1);
  assert.equal(u.ads.oldest_pending_h, 96);
  assert.equal(u.ads.time_to_review.median_h, 24);
  assert.equal(u.ads.campaigns_per_week.reduce((s, x) => s + x.n, 0), 1);
  assert.equal(u.ads.copy_edits_per_week.at(-1).n, 1);

  assert.equal(u.assets.awaiting_approval, 1);
  assert.equal(u.assets.time_to_publish.median_h, 24);
  assert.equal(u.assets.downloads_per_week.reduce((s, x) => s + x.n, 0), 2);
  assert.deepEqual(u.assets.top_types.map((t) => t.type).sort(), ['Logo', 'Photo']);

  assert.equal(u.feedback.time_to_first_response.median_h, 4); // the author's own edit after 1 h doesn't count
  assert.equal(u.feedback.time_to_done.median_h, 48);
  assert.equal(u.feedback.unanswered, 1);
  assert.deepEqual(u.feedback.open_by_status, [{ status: 'new', n: 1 }]);
  assert.deepEqual(u.feedback.by_project_12w.map((p) => p.project).sort(), ['requests', 'v2']);

  assert.equal(u.cards.total, 6);
  assert.equal(u.cards.verified_pct, 67); // verified + reviewed (an admin marked the flagged address OK)
  assert.equal(u.cards.needs_look_pct, 33);

  const text = JSON.stringify(u);
  for (const secret of ['@overyondr.com', 'Secret launch', 'Board memo', 'private message', 'Client', 'client-office', 'Wordmark', 'Ad one']) {
    assert.ok(!text.includes(secret), `usage must not contain "${secret}"`);
  }
});

test('computeUsage: retired card is hidden; a missing or broken database only affects its own section', async () => {
  const broken = fakeD1(); // no tables
  const u = await computeUsage(usageEnv({ CARDS_DB: cardsDb(true), ADS_DB: broken, ASSETS_DB: undefined }), NOW);
  assert.equal(u.cards.hidden, true);
  assert.match(u.ads.error, /Couldn't read it/);
  assert.match(u.assets.error, /Not connected/);
  assert.ok(u.requests.stages);
});

test('usage reads other databases only through readOnly()', async () => {
  const env = usageEnv();
  for (const k of ['REQUESTS_DB', 'ADS_DB', 'ASSETS_DB', 'FEEDBACK_DB', 'CARDS_DB']) {
    const real = env[k];
    env[k] = { prepare(sql) { assert.match(sql, /^\s*(SELECT|WITH)\b/i, `${k}: ${sql}`); return real.prepare(sql); } };
  }
  await computeUsage(env, NOW);
});

test('snapshots: one row per day, the latest is served', async () => {
  resetSchemaCache();
  const env = usageEnv();
  const { applySchema } = await import('../src/schema.js');
  await applySchema(env.DB);
  await snapshotUsage(env, { nowMs: NOW });
  await snapshotUsage(env, { nowMs: NOW + 3_600_000, trigger: 'refresh', by: OWNER });
  await snapshotUsage(env, { nowMs: NOW + 86_400_000 });
  const rows = env.DB.sqlite.prepare('SELECT day, trigger FROM usage_snapshots ORDER BY day').all();
  assert.deepEqual(rows.map((r) => [r.day, r.trigger]), [['2026-12-03', 'refresh'], ['2026-12-04', 'daily']]);
});

test('API: admins read the usage page; only owners refresh, rate-limited, audited, CSRF', async () => {
  resetSchemaCache();
  const env = usageEnv();
  const first = await callWorker(env, worker, '/api/usage', { as: ADMIN });
  assert.equal(first.status, 200);
  assert.equal(first.data.trigger, 'first view');
  assert.ok(first.data.usage.requests.stages);
  assert.equal((await callWorker(env, worker, '/api/usage/refresh', { method: 'POST', as: ADMIN })).status, 403);
  assert.equal((await callWorker(env, worker, '/api/usage/refresh', { method: 'POST', as: OWNER, csrf: false })).status, 403);
  // The first view was just now: refreshing again within 10 minutes is refused.
  assert.equal((await callWorker(env, worker, '/api/usage/refresh', { method: 'POST', as: OWNER })).status, 429);
  env.DB.sqlite.prepare("UPDATE usage_snapshots SET created_at = '2026-01-01T00:00:00.000Z'").run();
  const ok = await callWorker(env, worker, '/api/usage/refresh', { method: 'POST', as: OWNER });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.trigger, 'refresh');
  assert.ok(env.DB.sqlite.prepare("SELECT 1 FROM audit WHERE action = 'usage.refresh'").get());
  assert.equal((await callWorker(env, worker, '/api/usage', { as: null })).status, 401);
});

test('daily job takes the usage snapshot', async () => {
  resetSchemaCache();
  const env = usageEnv();
  const { runDaily } = await import('../src/daily.js');
  const out = await runDaily(env, { nowMs: NOW, backups: async () => ({ ok: 0 }), offsite: async () => ({}) });
  assert.equal(out.usage, true);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM usage_snapshots').get().n, 1);
  assert.deepEqual(out.ideas, { skipped: 'not Monday' });
});
