// Server errors (5xx, handled ones included) on quiet sites, staging never pages, deep health checks, and a replay of
// the Asset Library incident of 4 Dec 2026 01:20 UTC.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deepChecks, evaluateDeep, recordFeedbackProbe } from '../src/deep.js';
import { DEEP, ERRORS } from '../src/checks.js';
import { errorChecks, errorLine, evaluateErrors, parseServerErrors } from '../src/errors.js';
import { runFeedbackLoop } from '../src/feedbackloop.js';
import { runMonitor } from '../src/monitor.js';
import { applySchema, resetSchemaCache } from '../src/schema.js';
import { makeEnv, OWNER, probes } from './helpers.js';

const MIN = 60_000;
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/incident-2026-12-04.json', import.meta.url), 'utf8'));
const ASSETS = 'yondr-asset-library';
let env;
beforeEach(async () => { resetSchemaCache(); env = makeEnv({ CF_API_TOKEN: 'x' }); await applySchema(env.DB); });
const rows = (sql, ...a) => env.DB.sqlite.prepare(sql).all(...a).map((r) => ({ ...r }));
const state = (id) => rows('SELECT * FROM check_state WHERE check_id = ?', id)[0];

// A 5xx telemetry answer for the given [worker, ms] pairs, in the shape the API returns.
const resp = (list) => ({ events: { events: list.map(([w, ts], i) => ({ timestamp: ts, $metadata: { service: w, type: 'cf-worker-event', requestId: `r${i}` },
  $workers: { scriptName: w, event: { path: '/api/me', response: { status: 500 } } } })) } });
const fixed5xx = (list) => async (_env, nowMs) => parseServerErrors(resp(list.filter(([, ts]) => ts <= nowMs && ts > nowMs - ERRORS.windowMinutes * MIN)), null);
const traffic = (worker, requests, errors = 0) => async (_env, nowMs) => [{ worker, bucket: new Date(nowMs - 5 * MIN).toISOString(), requests, errors }];
const run = (worker, requests, list, nowMs) => errorChecks(env, nowMs, { fetchFn: traffic(worker, requests), fetch5xx: fixed5xx(list) })
  .then((r) => r.find((x) => x.id === `errors:${worker}`));

// ------------------------------------------------------------------------------------------- the quiet-site rule
test('quiet site: 2 server errors in 5 requests alert; one error once does not; 1 + 1 over two runs alerts', async () => {
  const T = Date.parse('2026-12-04T10:00:00Z');
  const two = await run(ASSETS, 5, [[ASSETS, T - 2 * MIN], [ASSETS, T - MIN]], T);
  assert.equal(two.ok, false);
  assert.equal(two.event, 'error_rate');
  assert.equal(two.severity, 'high', '40 % of requests failed');
  assert.match(two.title, /^Asset Library: 2 server errors in 15 minutes/);

  resetSchemaCache(); env = makeEnv({ CF_API_TOKEN: 'x' }); await applySchema(env.DB);
  const T1 = Date.parse('2026-12-04T11:00:00Z');
  const once = await run(ASSETS, 5, [[ASSETS, T1 - MIN]], T1);
  assert.equal(once.ok, true, 'a single error does not alert');
  assert.match(once.detail, /one error alone doesn't alert/);
  env.DB.sqlite.exec('DELETE FROM cf_cache');
  const later = await run(ASSETS, 5, [[ASSETS, T1 - MIN]], T1 + 5 * MIN);
  assert.equal(later.ok, true, 'the same error seen again in the next run is not a new one');
  env.DB.sqlite.exec('DELETE FROM cf_cache');
  const again = await run(ASSETS, 5, [[ASSETS, T1 - MIN], [ASSETS, T1 + 9 * MIN]], T1 + 10 * MIN);
  assert.equal(again.ok, false, 'a new error in the following run... ');
  env.DB.sqlite.exec('DELETE FROM cf_cache');

  // The consecutive rule on its own (pure): one error in the window, new this run, and one new in the run before.
  assert.equal(evaluateErrors(ASSETS, 5, 1, ERRORS, { newErrors: 1, prevNew: 0 }).ok, true);
  const repeat = evaluateErrors(ASSETS, 5, 1, ERRORS, { newErrors: 1, prevNew: 1 });
  assert.equal(repeat.ok, false);
  assert.match(repeat.detail, /two monitoring runs in a row/);
  // Busy sites keep the percentage rule: 1 error in 1000 requests is fine, 30 is a warning, 150 is high.
  assert.equal(evaluateErrors(ASSETS, 1000, 1).ok, true);
  assert.equal(evaluateErrors(ASSETS, 1000, 30).severity, 'warning');
  assert.equal(evaluateErrors(ASSETS, 1000, 150).severity, 'high');
});

test('server errors: stored per 5 minutes next to the analytics numbers; the Errors totals use the larger', async () => {
  const T = Date.parse('2026-12-04T10:00:00Z');
  await errorChecks(env, T, { fetchFn: traffic(ASSETS, 5, 0), fetch5xx: fixed5xx([[ASSETS, T - 2 * MIN], [ASSETS, T - MIN]]) });
  const stored = rows('SELECT SUM(server_errors) AS s, SUM(errors) AS e FROM worker_error_stats WHERE worker = ?', ASSETS)[0];
  assert.equal(stored.s, 2);
  assert.equal(stored.e, 0, 'analytics saw no failed invocations: the handled 500s are only in server_errors');
  const { errorTotals } = await import('../src/errors.js');
  assert.equal((await errorTotals(env.DB, new Date(T - 60 * MIN).toISOString())).get(ASSETS).errors, 2);
});

test('server errors: unchanged 5-minute buckets are not written again (D1 rows written)', async () => {
  const T = Date.parse('2026-12-04T10:00:00Z');
  const buckets = [0, 5, 10].map((m) => ({ worker: ASSETS, bucket: new Date(T - (m + 5) * MIN).toISOString(), requests: 10 + m, errors: 0 }));
  const opts = (list) => ({ fetchFn: async () => list, fetch5xx: fixed5xx([[ASSETS, T - MIN]]) });
  const writes = [];
  const batch = env.DB.batch.bind(env.DB);
  env.DB.batch = (stmts) => { writes.push(stmts.length); return batch(stmts); };
  await errorChecks(env, T, opts(buckets));
  assert.equal(writes.reduce((a, b) => a + b, 0), 4, 'first run: three buckets and one server-error count');
  writes.length = 0;
  env.DB.prepare("DELETE FROM cf_cache").run();
  await errorChecks(env, T, opts(buckets));
  assert.equal(writes.reduce((a, b) => a + b, 0), 0, 'same numbers: nothing written');
  await errorChecks(env, T, opts([...buckets.slice(1), { ...buckets[0], requests: 99 }]));
  assert.equal(writes.reduce((a, b) => a + b, 0), 1, 'only the changed bucket');
  assert.equal(rows('SELECT requests FROM worker_error_stats WHERE bucket = ?', buckets[0].bucket)[0].requests, 99);
  assert.equal(rows('SELECT SUM(server_errors) AS s FROM worker_error_stats')[0].s, 1);
});

test('server errors: Observability alone is enough; both sources down = not checked; permission errors are shown', async () => {
  const T = Date.parse('2026-12-04T10:00:00Z');
  const r = await errorChecks(env, T, { fetchFn: async () => { throw new Error('GraphQL: not authorized'); }, fetch5xx: fixed5xx([[ASSETS, T - MIN], [ASSETS, T - 2 * MIN]]) });
  const a = r.find((x) => x.id === `errors:${ASSETS}`);
  assert.equal(a.ok, false);
  assert.match(a.detail, /Workers analytics couldn't be read/);
  env.DB.sqlite.exec('DELETE FROM cf_cache');
  const none = await errorChecks(env, T, { fetchFn: async () => { throw new Error('a'); }, fetch5xx: async () => { throw new Error('Cloudflare API /accounts/x/workers/observability/telemetry/query: Authentication error'); } });
  assert.ok(none.every((x) => x.ok === null));
  assert.match(none[0].detail, /Authentication error/);
});

// ------------------------------------------------------------------------------------------- the 5xx source parser
test('5xx parser: counts 5xx responses per Worker, newest first, and takes the first line of the matching error log', () => {
  const p = parseServerErrors(FIXTURE.responses, FIXTURE.logs);
  assert.deepEqual(Object.keys(p), [ASSETS]);
  assert.equal(p[ASSETS].events.length, 2);
  assert.ok(p[ASSETS].events[0].ts > p[ASSETS].events[1].ts);
  assert.equal(p[ASSETS].events[0].status, 500);
  assert.equal(p[ASSETS].events[0].path, '/api/me');
  assert.match(p[ASSETS].message, /^request failed GET \/api\/me Error: D1_ERROR: internal error/);
  assert.doesNotMatch(p[ASSETS].message, /\n/, 'first line only');
  // Ignores non-5xx rows and rows without a Worker; personal data and query strings never reach a message.
  const odd = parseServerErrors({ events: { events: [
    { timestamp: 1, $metadata: { service: 'w' }, $workers: { event: { response: { status: 404 } } } },
    { timestamp: 2, $metadata: {}, $workers: { event: { response: { status: 500 } } } },
    { timestamp: 3, $metadata: { service: 'w', requestId: 'a' }, $workers: { event: { path: '/x?token=1', response: { status: 503 } } } },
  ] } }, { events: { events: [{ timestamp: 3, $metadata: { service: 'w', requestId: 'a', message: 'failed for dee.new@overyondr.com at https://w.overyondrdev.com/x?token=abc\n  at stack' } }] } });
  assert.equal(odd.w.events.length, 1);
  assert.equal(odd.w.events[0].path, '/x');
  assert.doesNotMatch(odd.w.message, /dee\.new|token=abc|stack/);
  assert.equal(errorLine(''), '');
  assert.deepEqual(parseServerErrors(null, null), {});
  // Hitting the read limit says "at least".
  const many = parseServerErrors(resp([['w', 1], ['w', 2]]), null, 2);
  assert.equal(many.w.capped, true);
  assert.match(evaluateErrors('w', 5, 2, ERRORS, { capped: true }).title, /at least 2 server errors/);
});

// ------------------------------------------------------------------------------------------- staging never pages
const quietGroups = { builds: async () => [], access: async () => [], inventory: async () => [], usage: async () => [], seats: async () => [], deep: async () => [] };

test('staging: a staging Worker with server errors fails and shows, but nobody is sent anything; production pages owners', async () => {
  const T = Date.parse('2026-12-04T10:00:00Z');
  const STG = 'yondr-asset-library-staging';
  const errors = (e, nowMs) => errorChecks(e, nowMs, { fetchFn: traffic(STG, 5), fetch5xx: fixed5xx([[STG, T - 2 * MIN], [STG, T - MIN], [STG, T - MIN + 1]]) });
  await runMonitor(env, { nowMs: T, force: true, probeFn: probes(), extra: { ...quietGroups, errors } });
  const s = state(`errors:${STG}`);
  assert.equal(s.status, 'fail', 'visible as failing');
  assert.match(s.detail, /Staging \(fictional data\): shown in Ops, never sent to anyone/);
  assert.equal(rows('SELECT alerted FROM incidents WHERE check_id = ?', `errors:${STG}`)[0].alerted, 0, 'an incident, not alerted');
  assert.equal(env.EMAIL.sent.length, 0, 'no email to anyone');
  // A staging gate that is down doesn't page either; an exposed staging site still does (security).
  await runMonitor(env, { nowMs: T + 5 * MIN, force: true, probeFn: probes({ 'https://staging-ads.overyondrdev.com/': { status: 503 } }), extra: { ...quietGroups, errors: async () => [] } });
  assert.equal(state('gate:staging-ads').status, 'fail');
  assert.equal(env.EMAIL.sent.length, 0);
  await runMonitor(env, { nowMs: T + 10 * MIN, force: true, probeFn: probes({ 'https://staging-assets.overyondrdev.com/': { status: 200 } }), extra: { ...quietGroups, errors: async () => [] } });
  assert.equal(env.EMAIL.sent.length, 1);
  assert.match(env.EMAIL.sent[0].subject || JSON.stringify(env.EMAIL.sent[0]), /open to the public/);
});

// ------------------------------------------------------------------------------------------- deep health checks
const OK = () => new Response('{}', { status: 200 });
test('deep checks: token endpoint 200 = fine, 500 twice = site down (high), no token = not checked; D1 reads; feedback answer', async () => {
  const asset = DEEP.checks.find((c) => c.id === 'deep:assets');
  const none = await deepChecks(env, Date.now(), { retryMs: 0 });
  assert.equal(none.find((r) => r.id === 'deep:assets').ok, null, 'no ASSETS_OPS_READ_TOKEN: not checked, no alert');
  assert.match(none.find((r) => r.id === 'deep:assets').detail, /ASSETS_OPS_READ_TOKEN/);
  assert.equal(none.find((r) => r.id === 'deep:feedback').ok, null, 'not checked without OPS_INGEST_TOKEN or the FEEDBACK binding');
  for (const id of ['db:yondr-feedback', 'db:yondr-ad-portal-db', 'db:yondr-asset-library', 'db:yondr-marketing-requests-db', 'db:yondr-christmas-cards']) {
    assert.equal(none.find((r) => r.id === id).ok, true, `${id}: SELECT 1 through the read-only binding`);
  }

  env.ASSETS_OPS_READ_TOKEN = 'read-token';
  const seen = [];
  const good = await deepChecks(env, Date.now(), { retryMs: 0, fetchFn: async (url, init) => { seen.push({ url, init }); return OK(); } });
  assert.equal(good.find((r) => r.id === 'deep:assets').ok, true);
  assert.equal(seen[0].url, asset.url);
  assert.equal(seen[0].init.headers['x-ops-token'], 'read-token');

  let n = 0;
  const bad = await deepChecks(env, Date.now(), { retryMs: 0, fetchFn: async () => { n++; return new Response('{}', { status: 500 }); } });
  const b = bad.find((r) => r.id === 'deep:assets');
  assert.equal(n, 2, 'retried once');
  assert.equal(b.ok, false);
  assert.equal(b.event, 'site_down');
  assert.equal(b.severity, 'high');
  assert.match(b.detail, /answered 500 instead of 200, twice in a row/);
  // A blip that passes on the retry is fine.
  let m = 0;
  const blip = await deepChecks(env, Date.now(), { retryMs: 0, fetchFn: async () => (++m === 1 ? new Response('', { status: 500 }) : OK()) });
  assert.equal(blip.find((r) => r.id === 'deep:assets').ok, true);
  // Too slow = failing (pure).
  assert.equal(evaluateDeep(asset, { status: 200, ms: DEEP.timeoutMs + 1 }).ok, false);
  assert.match(evaluateDeep(asset, { error: 'timed out after 5 s', ms: 5000 }).detail, /timed out/);

  // A database that errors.
  env.ADS_DB = { prepare: () => ({ first: async () => { throw new Error('D1_ERROR: internal error'); } }) };
  const dbBad = (await deepChecks(env, Date.now(), { retryMs: 0, fetchFn: async () => OK() })).find((r) => r.id === 'db:yondr-ad-portal-db');
  assert.equal(dbBad.ok, false);
  assert.match(dbBad.detail, /D1_ERROR: internal error/);
  delete env.CARDS_DB;
  assert.equal((await deepChecks(env, Date.now(), { retryMs: 0, fetchFn: async () => OK() })).find((r) => r.id === 'db:yondr-christmas-cards').ok, null);
});

test('deep checks: the ad library, marketing requests and cards answer through their own Worker (GET /api/ops/health)', async () => {
  const want = { 'deep:ads': ['ADS_OPS_HEALTH_TOKEN', 'https://ads.overyondrdev.com/api/ops/health'],
    'deep:requests': ['REQUESTS_OPS_HEALTH_TOKEN', 'https://requests.overyondrdev.com/api/ops/health'],
    'deep:cards': ['CARDS_OPS_HEALTH_TOKEN', 'https://cards.overyondrdev.com/api/ops/health'] };
  const e = { ...env };
  for (const [, [token]] of Object.entries(want)) delete e[token];
  const none = await deepChecks(e, Date.now(), { retryMs: 0, fetchFn: async () => { throw new Error('must not be called without a token'); } });
  for (const [id, [token]] of Object.entries(want)) {
    const r = none.find((x) => x.id === id);
    assert.equal(r.ok, null, `${id}: not checked without ${token}`);
    assert.match(r.detail, new RegExp(token));
  }
  for (const [id, [token]] of Object.entries(want)) e[token] = `${id}-token`;
  const seen = {};
  const good = await deepChecks(e, Date.now(), { retryMs: 0, fetchFn: async (url, init) => { seen[url] = init.headers['x-ops-token']; return OK(); } });
  for (const [id, [, url]] of Object.entries(want)) {
    assert.equal(good.find((x) => x.id === id).ok, true, id);
    assert.equal(seen[url], `${id}-token`, `${id} sends its own token`);
  }
  const down = await deepChecks(e, Date.now(), { retryMs: 0, fetchFn: async (url) => new Response('{}', { status: url.includes('cards') ? 401 : 200 }) });
  const c = down.find((x) => x.id === 'deep:cards');
  assert.equal(c.ok, false);
  assert.equal(c.event, 'site_down');
  assert.match(c.detail, /answered 401/);
});

test('deep:feedback probes GET /api/ops/health over the FEEDBACK binding; fails only on two slow or failed answers in a row', async () => {
  const T = Date.now();
  const check = DEEP.checks.find((c) => c.id === 'deep:feedback');
  assert.equal(check.kind, 'endpoint');
  assert.equal(check.url, 'https://feedback.overyondrdev.com/api/ops/health');
  const e = { ...env, OPS_INGEST_TOKEN: 'ingest-token-0123456789abcdef0123456789' };
  delete e.FEEDBACK;
  const internet = async () => { throw new Error('must go over the service binding'); };
  const one = async (nowMs = T) => (await deepChecks(e, nowMs, { retryMs: 0, fetchFn: internet })).find((x) => x.id === 'deep:feedback');
  assert.match((await one()).detail, /FEEDBACK service binding is missing/);
  assert.equal((await one()).ok, null);

  const calls = [];
  let answers = [];
  e.FEEDBACK = { fetch: async (req) => {
    calls.push({ url: req.url, method: req.method, token: req.headers.get('x-ops-token') });
    const a = answers.length ? answers.shift() : { status: 200 };
    if (a.delay) await new Promise((r) => setTimeout(r, a.delay));
    return Response.json(a.status === 200 ? { ok: true, db_ms: 3 } : { error: 'x' }, { status: a.status });
  } };
  const good = await one();
  assert.equal(good.ok, true);
  assert.deepEqual(calls, [{ url: check.url, method: 'GET', token: e.OPS_INGEST_TOKEN }]);

  // One slow or failed answer followed by a good one: fine (retried once).
  answers = [{ status: 500 }];
  assert.equal((await one()).ok, true);
  const fast = { ...DEEP, timeoutMs: 50 };
  answers = [{ status: 200, delay: 80 }];
  const blip = (await deepChecks(e, T, { retryMs: 0, fetchFn: internet, cfg: fast })).find((x) => x.id === 'deep:feedback');
  assert.equal(blip.ok, true, 'one slow answer is not an alert');
  // Two in a row: site down (high).
  answers = [{ status: 200, delay: 80 }, { status: 200, delay: 80 }];
  const slow = (await deepChecks(e, T, { retryMs: 0, fetchFn: internet, cfg: fast })).find((x) => x.id === 'deep:feedback');
  assert.equal(slow.ok, false);
  assert.equal(slow.event, 'site_down');
  assert.match(slow.detail, /twice in a row/);
  answers = [{ status: 503 }, { status: 503 }];
  assert.match((await one()).detail, /answered 503 instead of 200, twice in a row/);
  // No token: not checked, and nothing is called.
  calls.length = 0;
  assert.equal((await deepChecks({ ...e, OPS_INGEST_TOKEN: '' }, T, { retryMs: 0, fetchFn: internet })).find((x) => x.id === 'deep:feedback').ok, null);
  assert.equal(calls.length, 0);
});

test('deep:feedback: the auto-fix run\'s notify time is shown as information only, never the alert', async () => {
  const T = Date.now();
  const e = { ...env, OPS_INGEST_TOKEN: 'ingest-token-0123456789abcdef0123456789' };
  // The notify call is slow (the 9 Dec 2026 alerts), the health endpoint is fine: no alert, the time is in the detail.
  e.FEEDBACK = { fetch: async (req) => (new URL(req.url).pathname === '/api/ops/notify' ? Response.json({ ok: true }) : Response.json({ ok: true, db_ms: 2 })) };
  await runFeedbackLoop(e, { nowMs: T });
  await recordFeedbackProbe(e.DB, { status: 200, ms: 6500 }, T);
  const r = (await deepChecks(e, T + MIN, { retryMs: 0 })).find((x) => x.id === 'deep:feedback');
  assert.equal(r.ok, true);
  assert.match(r.detail, /Information only: the auto-fix run's notify call at \d\d:\d\d UTC answered 200 in 6\.5 s/);
  // A failed notify call does not fail the check either.
  e.FEEDBACK = { fetch: async (req) => (new URL(req.url).pathname === '/api/ops/notify' ? Response.json({ error: 'x' }, { status: 500 }) : Response.json({ ok: true, db_ms: 2 })) };
  await runFeedbackLoop(e, { nowMs: T + 5 * MIN });
  const r2 = (await deepChecks(e, T + 6 * MIN, { retryMs: 0 })).find((x) => x.id === 'deep:feedback');
  assert.equal(r2.ok, true);
  assert.match(r2.detail, /answered 500/);
  await recordFeedbackProbe(e.DB, { status: 0, error: 'network lost' }, T + 6 * MIN);
  assert.match((await deepChecks(e, T + 7 * MIN, { retryMs: 0 })).find((x) => x.id === 'deep:feedback').detail, /failed \(network lost\)/);
  // A stale notify answer adds nothing.
  assert.doesNotMatch((await deepChecks(e, T + 60 * MIN, { retryMs: 0 })).find((x) => x.id === 'deep:feedback').detail, /Information only/);
});

// ------------------------------------------------------------------------------------------- incident replay
test('replay: the Asset Library incident of 4 Dec 2026 (two handled 500s at 01:20 UTC, 5 requests) now alerts the owners', async () => {
  const events = FIXTURE.responses.events.events.map((e) => [e.$metadata.service, e.timestamp]);
  assert.equal(new Date(events[0][1]).toISOString().slice(0, 16), '2026-12-04T01:20');
  // What Workers analytics said: 0 failed invocations in 5 requests. The old rule (no 5xx source, ≥ 20 requests) saw nothing.
  assert.equal(evaluateErrors(ASSETS, 5, 0).ok, true);
  // The run at 01:25 UTC with the new rule and the real telemetry answers (trimmed fixture).
  const T = Date.parse('2026-12-04T01:25:00Z');
  const errors = (e, nowMs) => errorChecks(e, nowMs, { fetchFn: traffic(ASSETS, 5, 0), fetch5xx: async () => parseServerErrors(FIXTURE.responses, FIXTURE.logs) });
  await runMonitor(env, { nowMs: T, force: true, probeFn: probes(), extra: { ...quietGroups, errors } });
  const s = state(`errors:${ASSETS}`);
  assert.equal(s.status, 'fail');
  assert.equal(s.severity, 'high');
  assert.match(s.title, /Asset Library: 2 server errors in 15 minutes \(40 % of requests\)/);
  assert.match(s.detail, /at 01:20 UTC/);
  assert.match(s.detail, /D1_ERROR: internal error/);
  const mail = env.EMAIL.sent.find((m) => JSON.stringify(m).includes('Asset Library'));
  assert.ok(mail, 'the owner got an email');
  assert.ok(JSON.stringify(mail).includes(OWNER));
  assert.match(JSON.stringify(mail), /ops\.overyondrdev\.com\/#errors/);
});
