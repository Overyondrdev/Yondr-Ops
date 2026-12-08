// Cloudflare API evaluations: builds, Access Bypass app, inventory and usage thresholds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAccess, evaluateBuilds, evaluateInventory, evaluateUsage, usageChecks } from '../src/cloudflare.js';
import { mockFetch } from './helpers.js';

const build = (outcome, branch, at, uuid = at) => ({ build_uuid: uuid, build_outcome: outcome, created_on: at, build_trigger_metadata: { branch, commit_hash: 'abcdef0123' } });

test('builds: only the latest finished production build counts (PR previews ignored)', () => {
  const ok = evaluateBuilds('overyondr-website-v1', 'main', [build('fail', 'feature-x', '2026-11-27T10:00:00Z'), build('success', 'main', '2026-11-27T09:00:00Z')]);
  assert.equal(ok.ok, true);
  const bad = evaluateBuilds('overyondr-website-v1', 'main', [build('success', 'main', '2026-11-26T09:00:00Z'), build('fail', 'main', '2026-11-27T09:00:00Z', 'b2')]);
  assert.equal(bad.event, 'deploy_failed');
  assert.equal(bad.severity, 'high');
  assert.equal(bad.fingerprint, 'b2');
  const cancelled = evaluateBuilds('w', 'main', [build('cancelled', 'main', '2026-11-27T10:00:00Z'), build('success', 'main', '2026-11-27T09:00:00Z')]);
  assert.equal(cancelled.ok, true);
  assert.equal(evaluateBuilds('w', 'main', []).ok, null);
});

test('Access: every gated host must be in the Bypass app', () => {
  const hosts = ['v1.overyondrdev.com', 'ops.overyondrdev.com'];
  const app = { name: 'Yondr sites (Google sign-in)', domain: 'v1.overyondrdev.com', destinations: [{ type: 'public', uri: 'v1.overyondrdev.com' }], policies: [{ decision: 'bypass' }] };
  const r = evaluateAccess([app], hosts);
  assert.equal(r.ok, false);
  assert.equal(r.event, 'config_drift');
  assert.equal(r.severity, 'warning');
  assert.match(r.detail, /ops\.overyondrdev\.com/);
  assert.equal(evaluateAccess([{ ...app, destinations: [...app.destinations, { uri: 'ops.overyondrdev.com/' }] }], hosts).ok, true);
  assert.equal(evaluateAccess([], hosts).fingerprint, 'missing-app');
  assert.match(evaluateAccess([{ ...app, self_hosted_domains: hosts, policies: [{ decision: 'allow' }] }], hosts).detail, /no Bypass policy/);
});

test('Access: no app on overyondrdev.com may cost seats (the catch-all included)', () => {
  const hosts = ['v1.overyondrdev.com'];
  const app = { name: 'Yondr sites (Google sign-in)', destinations: [{ uri: 'v1.overyondrdev.com' }], policies: [{ decision: 'bypass' }] };
  const wildcard = { name: 'catch-all', domain: '*.overyondrdev.com', destinations: [{ uri: '*.overyondrdev.com' }], policies: [{ decision: 'bypass' }] };
  assert.equal(evaluateAccess([app, wildcard], hosts).ok, true);
  const r = evaluateAccess([app, { ...wildcard, policies: [{ decision: 'allow' }] }], hosts);
  assert.equal(r.ok, false);
  assert.equal(r.severity, 'high');
  assert.match(r.detail, /catch-all/);
  assert.equal(r.fingerprint, 'seat:catch-all');
  // Apps for other domains are not ours to judge.
  assert.equal(evaluateAccess([app, { name: 'other', domain: 'example.com', policies: [{ decision: 'allow' }] }], hosts).ok, true);
});

test('inventory: new or missing resources are a warning with a stable fingerprint', () => {
  assert.equal(evaluateInventory('d1', ['a', 'b'], ['b', 'a']).ok, true);
  const r = evaluateInventory('r2', ['a', 'c'], ['a', 'b']);
  assert.equal(r.ok, false);
  assert.match(r.detail, /New .*c/);
  assert.match(r.detail, /Missing: b/);
  assert.equal(r.fingerprint, '+c-b');
});

test('usage: warning at 70 %, high at 90 %', () => {
  assert.equal(evaluateUsage('workers_requests', 69_999).ok, true);
  assert.equal(evaluateUsage('workers_requests', 70_000).severity, 'warning');
  assert.equal(evaluateUsage('workers_requests', 95_000).severity, 'high');
  assert.equal(evaluateUsage('d1_rows_written', 91_000).event, 'usage_limit');
});

test('usage checks: one unavailable GraphQL dataset is skipped without hiding the others', async (t) => {
  mockFetch(t, (url, init) => {
    const q = JSON.parse(init.body).query;
    if (q.includes('aiInferenceAdaptiveGroups')) return Response.json({ data: null, errors: [{ message: 'unknown field' }] });
    const node = q.includes('workersInvocationsAdaptive') ? { workersInvocationsAdaptive: [{ sum: { requests: 80_000 } }] }
      : { d1AnalyticsAdaptiveGroups: [{ sum: { rowsRead: 10, rowsWritten: 10 } }] };
    return Response.json({ data: { viewer: { accounts: [node] } } });
  });
  const r = await usageChecks({ CF_API_TOKEN: 'x' }, Date.parse('2026-11-27T12:00:00Z'));
  assert.equal(r.find((x) => x.id === 'cf:usage:workers_requests').severity, 'warning');
  assert.equal(r.find((x) => x.id === 'cf:usage:d1_rows_read').ok, true);
  assert.equal(r.find((x) => x.id === 'cf:usage:ai_neurons').ok, null);
  const none = await usageChecks({}, Date.now());
  assert.ok(none.every((x) => x.ok === null));
});

test('Access: hosts covered by their own Bypass app count; wildcard Allow apps never do', async () => {
  const { evaluateAccess } = await import('../src/cloudflare.js');
  const apps = [
    { name: 'Main', destinations: [{ uri: 'a.example.com' }], policies: [{ decision: 'bypass' }] },
    { name: 'Own', destinations: [{ uri: 'b.example.com' }], policies: [{ decision: 'bypass' }] },
    { name: 'Wild', destinations: [{ uri: '*.example.com' }], policies: [{ decision: 'allow' }] },
    { name: 'Allow', destinations: [{ uri: 'c.example.com' }], policies: [{ decision: 'allow' }] },
  ];
  const r = evaluateAccess(apps, ['a.example.com', 'b.example.com', 'c.example.com'], 'Main');
  assert.equal(r.ok, false);
  assert.match(r.detail, /c\.example\.com/);
  assert.doesNotMatch(r.detail, /b\.example\.com/);
  assert.equal(evaluateAccess(apps, ['a.example.com', 'b.example.com'], 'Main').ok, true);
});

// ------------------------------------------------------------------------------------------ usage against the plan
test('plan: standard (and unbound) usage model = Workers Paid; anything else = Free', async () => {
  const { planFromModel } = await import('../src/cloudflare.js');
  assert.equal(planFromModel('standard'), 'paid');
  assert.equal(planFromModel('unbound'), 'paid');
  assert.equal(planFromModel('bundled'), 'free');
  assert.equal(planFromModel(undefined), 'free');
});

test('usage on Free: the daily thresholds and outage wording are unchanged', () => {
  const free = { plan: 'free', source: 'detected' };
  assert.equal(evaluateUsage('d1_rows_written', 69_999, undefined, free).ok, true);
  assert.equal(evaluateUsage('d1_rows_written', 70_000, undefined, free).severity, 'warning');
  const r = evaluateUsage('d1_rows_written', 195_509, undefined, free);
  assert.equal(r.severity, 'high');
  assert.equal(r.title, 'D1 rows written at 196 % of the free daily limit');
  assert.match(r.detail, /195,509 of 100,000 today, UTC\)\. Past 100 % requests start failing until midnight UTC\./);
  assert.match(r.detail, /Plan: Workers Free \(detected\)\./);
});

test('usage on Paid: monthly included amounts, cost wording, never "failing"', () => {
  const paid = { plan: 'paid', source: 'detected' };
  const ok = evaluateUsage('d1_rows_written', 195_509, undefined, paid);
  assert.equal(ok.ok, true);
  assert.match(ok.detail, /0 % \(195,509 of 50,000,000 included this month so far/);
  assert.match(ok.detail, /Plan: Workers Paid \(detected\)\./);
  assert.equal(evaluateUsage('workers_requests', 6_999_999, undefined, paid).ok, true);
  const warn = evaluateUsage('workers_requests', 7_000_000, undefined, paid);
  assert.equal(warn.severity, 'warning');
  assert.equal(warn.title, 'Workers requests at 70 % of the monthly included amount');
  assert.match(warn.detail, /billed per use; nothing stops working/);
  const high = evaluateUsage('d1_rows_read', 23_000_000_000, undefined, paid);
  assert.equal(high.severity, 'high');
  assert.match(high.detail, /Close to the included amount/);
  const over = evaluateUsage('d1_rows_written', 60_000_000, undefined, paid);
  assert.equal(over.severity, 'high');
  assert.match(over.detail, /Over the included amount: billed per use\./);
  const storage = evaluateUsage('d1_storage', 4_600_000_000, undefined, paid);
  assert.equal(storage.severity, 'high');
  assert.match(storage.detail, /4\.6 GB of 5 GB included/);
  assert.equal(evaluateUsage('ai_neurons', 9_500, undefined, paid).title, 'Workers AI neurons at 95 % of the daily included amount');
  for (const r of [ok, warn, high, over, storage]) assert.doesNotMatch(`${r.title} ${r.detail}`, /fail/i);
});

async function schemaFor(db) {
  const m = await import('../src/schema.js');
  m.resetSchemaCache();
  await m.ensureSchema(db);
}

/** GraphQL + REST stand-in: account settings answer `model` (or fail when null); usage numbers per dataset. */
function cfMock(t, { model = 'standard', requests = 80_000, written = 10, storage = 1_000 } = {}) {
  return mockFetch(t, (url, init) => {
    if (url.includes('/workers/account-settings')) {
      return model === null ? Response.json({ success: false, errors: [{ message: 'boom' }] }, { status: 500 })
        : Response.json({ success: true, result: { default_usage_model: model } });
    }
    if (url.includes('/d1/database')) return Response.json({ success: true, result: [{ name: 'a', file_size: storage }], result_info: { total_pages: 1 } });
    const q = JSON.parse(init.body).query;
    if (q.includes('aiInferenceAdaptiveGroups')) return Response.json({ data: { viewer: { accounts: [{ aiInferenceAdaptiveGroups: [{ sum: { totalNeurons: 5 } }] }] } } });
    const node = q.includes('workersInvocationsAdaptive') ? { workersInvocationsAdaptive: [{ sum: { requests } }] }
      : { d1AnalyticsAdaptiveGroups: [{ sum: { rowsRead: 10, rowsWritten: written } }] };
    return Response.json({ data: { viewer: { accounts: [node] } } });
  });
}

test('usage checks: a standard account is checked monthly against Workers Paid, with storage', async (t) => {
  const { makeEnv } = await import('./helpers.js');
  const env = makeEnv({ CF_API_TOKEN: 'x' });
  await schemaFor(env.DB);
  const calls = cfMock(t, { written: 195_509 });
  const r = await usageChecks(env, Date.parse('2026-12-08T12:00:00Z'));
  const w = r.find((x) => x.id === 'cf:usage:d1_rows_written');
  assert.equal(w.ok, true);
  assert.match(w.detail, /Workers Paid \(detected\)/);
  assert.ok(r.find((x) => x.id === 'cf:usage:d1_storage'));
  const d1 = calls.find((c) => c.init.body && c.init.body.includes('rowsWritten'));
  assert.deepEqual([JSON.parse(d1.init.body).variables.d, JSON.parse(d1.init.body).variables.d2], ['2026-12-01', '2026-12-08']);
});

test('usage checks: the owner setting overrides detection', async (t) => {
  const { makeEnv } = await import('./helpers.js');
  const { setSetting } = await import('../src/settings.js');
  const env = makeEnv({ CF_API_TOKEN: 'x' });
  await schemaFor(env.DB);
  await setSetting(env.DB, 'cloudflare_plan', 'free', 'test');
  const calls = cfMock(t, { written: 195_509 });
  const r = await usageChecks(env, Date.parse('2026-12-08T12:00:00Z'));
  const w = r.find((x) => x.id === 'cf:usage:d1_rows_written');
  assert.equal(w.severity, 'high');
  assert.match(w.detail, /Workers Free \(owner setting\)/);
  assert.equal(r.find((x) => x.id === 'cf:usage:d1_storage'), undefined);
  assert.ok(!calls.some((c) => c.url.includes('account-settings')));
});

test('usage plan: a failed lookup uses the last known plan, else Free', async (t) => {
  const { makeEnv } = await import('./helpers.js');
  const { usagePlan } = await import('../src/cloudflare.js');
  const env = makeEnv({ CF_API_TOKEN: 'x' });
  await schemaFor(env.DB);
  const t0 = Date.parse('2026-12-08T12:00:00Z');
  cfMock(t, { model: null });
  const none = await usagePlan(env, { nowMs: t0 });
  assert.deepEqual([none.plan, none.source], ['free', 'default']);
  assert.match(none.error, /boom/);
  // A good answer, then (after the cache expired) a failure: the last known plan stays.
  await env.DB.prepare("INSERT INTO cf_cache (key, value, fetched_at) VALUES ('workers:account-settings', ?, ?)")
    .bind(JSON.stringify({ default_usage_model: 'standard' }), new Date(t0 - 3 * 3_600_000).toISOString()).run();
  const last = await usagePlan(env, { nowMs: t0 });
  assert.deepEqual([last.plan, last.source], ['paid', 'last known']);
});
