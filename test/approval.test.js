// Owner approval of automatic fixes (src/approval.js): the guard's report → awaiting_approval, Approve and publish
// (owners only, CSRF, audited, auto-merge pinned to the commit), Reject (closes the PR, a person takes over), the
// backstop that finds fixes whose guard report was lost, and the 24-hour reminder (never a timeout or revert).
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { route } from '../src/alerts.js';
import { checksSummary, needsApproval } from '../src/approval.js';
import { effectiveStatus } from '../src/autofix.js';
import { applySchema, resetSchemaCache } from '../src/schema.js';
import { watchFixes } from '../src/verify.js';
import { ADMIN, callWorker, makeEnv, mockFetch, OWNER, TOKEN } from './helpers.js';

const BASE = 'https://ops.overyondrdev.com';
const V1 = 'Overyondrdev/overyondr-website-v1';
const PR_URL = `https://github.com/${V1}/pull/66`;
const HEAD = 'b'.repeat(40);
const MERGED = 'c'.repeat(40);
const T0 = Date.parse('2026-12-02T10:00:00Z');
const H = 3_600_000;
let env;

beforeEach(async () => {
  resetSchemaCache();
  env = makeEnv();
  await applySchema(env.DB);
});

const call = (path, opts) => callWorker(env, worker, path, opts);
const ingest = (body) => worker.fetch(new Request(`${BASE}/api/autofix/events`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ops-token': TOKEN }, body: JSON.stringify(body) }), env, {});
const get = (id) => env.DB.sqlite.prepare('SELECT * FROM autofixes WHERE id = ?').get(id);
const events = (id) => env.DB.sqlite.prepare('SELECT * FROM autofix_events WHERE autofix_id = ? ORDER BY id').all(id);
const audits = (action) => env.DB.sqlite.prepare('SELECT * FROM audit WHERE action = ?').all(action);
const subjects = () => env.EMAIL.sent.map((m) => m.subject);

function fix(over = {}) {
  const f = { repo: V1, title: 'Fix the broken careers link', status: 'pr_open', pr_url: PR_URL, feedback_id: 7, project: 'portal', severity: 'normal',
    classification: 'objective', payload: JSON.stringify({ feedback_id: 7, type: 'bug', message: 'The careers link on the test page goes nowhere.', url: 'https://overyondrdev.com/autofix-test', screenshots: ['/api/attachments/abc'] }),
    created_at: new Date(T0 - H).toISOString(), updated_at: new Date(T0 - H).toISOString(), ...over };
  const keys = Object.keys(f);
  return env.DB.sqlite.prepare(`INSERT INTO autofixes (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')}) RETURNING id`).get(...keys.map((k) => f[k])).id;
}

const pr = (over = {}) => ({ number: 66, html_url: PR_URL, title: 'Auto-fix: Fix the broken careers link', state: 'open', merged: false, draft: false, auto_merge: null,
  node_id: 'PR_node', head: { sha: HEAD }, mergeable_state: 'blocked', additions: 1, deletions: 1, changed_files: 1, ...over });
const GREEN = { check_runs: [{ name: 'guard', status: 'completed', conclusion: 'success' }, { name: 'build', status: 'completed', conclusion: 'success' }] };

/** A fake GitHub. Returns the calls. */
function github(t, { pull = pr(), runs = GREEN, graphql = { data: {} }, merge = { sha: MERGED, merged: true } } = {}) {
  env.GITHUB_TOKEN = 'gh-test';
  return mockFetch(t, (url, init) => {
    const m = init.method || 'GET';
    const p = new URL(url).pathname;
    if (m === 'GET' && p.endsWith('/pulls/66')) return Response.json(pull);
    if (m === 'GET' && p.endsWith('/pulls/66/files')) return Response.json([{ filename: 'src/pages/portal-autofix-test.astro', status: 'modified', additions: 1, deletions: 1 }]);
    if (m === 'GET' && p.includes('/check-runs')) return Response.json(runs);
    if (m === 'POST' && p === '/graphql') return Response.json(graphql);
    if (m === 'PUT' && p.endsWith('/pulls/66/merge')) return Response.json(merge);
    if (m === 'POST' && p.endsWith('/comments')) return Response.json({ id: 1 });
    if (m === 'PATCH' && p.endsWith('/pulls/66')) return Response.json({ ...pull, state: 'closed' });
    return Response.json({ message: 'not found' }, { status: 404 });
  });
}

test('effectiveStatus: late or follow-up reports never undo the guard or an owner', () => {
  assert.equal(effectiveStatus('awaiting_approval', 'pr_open'), 'awaiting_approval');
  assert.equal(effectiveStatus('approved', 'pr_open'), 'approved');
  assert.equal(effectiveStatus('owner_rejected', 'failed'), 'owner_rejected');
  assert.equal(effectiveStatus('approved', 'awaiting_approval'), 'awaiting_approval', 'a new push needs a new approval');
  assert.equal(effectiveStatus('merged', 'awaiting_approval'), 'merged');
  assert.equal(effectiveStatus('awaiting_approval', 'merged'), 'merged');
  assert.equal(effectiveStatus('awaiting_approval', 'checks_failed'), 'checks_failed');
  assert.equal(effectiveStatus('pr_open', 'awaiting_approval'), 'awaiting_approval');
});

test('checksSummary and needsApproval', () => {
  assert.equal(checksSummary(GREEN.check_runs).state, 'passed');
  assert.equal(checksSummary([]).state, 'none');
  assert.equal(checksSummary([{ name: 'build', status: 'in_progress' }]).state, 'pending');
  assert.equal(checksSummary([{ name: 'build', status: 'completed', conclusion: 'failure' }, { name: 'x', status: 'queued' }]).state, 'failed');
  const e = { status: 'pr_open' };
  assert.equal(needsApproval(e, pr(), checksSummary(GREEN.check_runs)), true);
  assert.equal(needsApproval(e, pr({ auto_merge: { merge_method: 'squash' } }), checksSummary(GREEN.check_runs)), false, 'old flow: auto-merge already on');
  assert.equal(needsApproval(e, pr(), checksSummary([{ name: 'build', status: 'completed', conclusion: 'success' }])), false, 'the guard must have passed');
  assert.equal(needsApproval({ status: 'awaiting_approval' }, pr(), checksSummary(GREEN.check_runs)), false);
});

test('guard report → awaiting_approval: owners alerted (even unsubscribed), a late pr_open keeps it waiting', async () => {
  const id = fix({ status: 'fixing' });
  let r = await ingest({ id, status: 'pr_open', pr_url: PR_URL, actor: 'github-actions', message: 'Pull request opened.' });
  assert.equal(r.status, 200);
  r = await ingest({ id, status: 'awaiting_approval', pr_url: PR_URL, actor: 'autofix-guard', message: 'Guard passed (1 file, 2 lines).' });
  assert.equal(r.status, 200);
  const e = get(id);
  assert.equal(e.status, 'awaiting_approval');
  assert.ok(e.awaiting_at);
  const mail = env.EMAIL.sent.filter((m) => /waiting for your approval/.test(m.subject));
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to, OWNER);
  assert.match(mail[0].subject, /\[Warning\]/);
  assert.ok(mail[0].text.includes('The careers link on the test page goes nowhere.'));
  assert.ok(mail[0].text.includes(`/#autofix/${id}`));
  // The publish job's report arriving after the guard's doesn't undo it.
  await ingest({ id, status: 'pr_open', actor: 'github-actions' });
  assert.equal(get(id).status, 'awaiting_approval');
  assert.match(events(id).at(-1).message, /stays "awaiting_approval"/);
});

test('owners only see their quiet hours respected for approvals, unless the bug is critical', () => {
  const owners = new Set([OWNER]);
  const subscribers = [{ id: 1, email: OWNER, active: 1, min_severity: 'all', quiet_start: '00:00', quiet_end: '23:59', timezone: 'UTC' }];
  const nowMs = Date.parse('2026-12-02T12:00:00Z');
  assert.deepEqual(route({ type: 'autofix_awaiting_approval', severity: 'warning' }, { subscribers, subscriptions: [], owners, nowMs }).email, []);
  assert.deepEqual(route({ type: 'autofix_awaiting_approval', severity: 'critical' }, { subscribers, subscriptions: [], owners, nowMs }).email, [OWNER]);
  assert.deepEqual(route({ type: 'autofix_awaiting_approval', severity: 'warning' }, { subscribers: [], subscriptions: [], owners, nowMs }).email, [OWNER]);
  // Other owner-forced alerts keep ignoring quiet hours.
  assert.deepEqual(route({ type: 'restore_drill_failed', severity: 'high' }, { subscribers, subscriptions: [], owners, nowMs }).email, [OWNER]);
});

test('approval details: the bug, the change and the checks for the owner', async (t) => {
  const id = fix({ status: 'awaiting_approval' });
  github(t);
  const d = (await call(`/api/autofix/${id}/approval`)).data;
  assert.equal(d.bug.url, 'https://overyondrdev.com/autofix-test');
  assert.deepEqual(d.bug.screenshots, ['https://feedback.overyondrdev.com/api/attachments/abc']);
  assert.equal(d.pr.files_url, `${PR_URL}/files`);
  assert.equal(d.pr.files[0].filename, 'src/pages/portal-autofix-test.astro');
  assert.equal(d.pr.head_sha, HEAD);
  assert.equal(d.checks.state, 'passed');
});

test('approve: owners only, CSRF required; turns on auto-merge pinned to the commit seen; audited', async (t) => {
  const id = fix({ status: 'awaiting_approval' });
  const calls = github(t);
  assert.equal((await call(`/api/autofix/${id}/approve`, { method: 'POST', as: ADMIN, body: { head_sha: HEAD } })).status, 403);
  assert.equal((await call(`/api/autofix/${id}/approve`, { method: 'POST', as: OWNER, csrf: false, body: { head_sha: HEAD } })).status, 403);
  assert.equal(get(id).status, 'awaiting_approval');
  // The pull request moved on since the owner looked: refused.
  const moved = await call(`/api/autofix/${id}/approve`, { method: 'POST', as: OWNER, body: { head_sha: 'd'.repeat(40) } });
  assert.equal(moved.status, 409);
  const ok = await call(`/api/autofix/${id}/approve`, { method: 'POST', as: OWNER, body: { head_sha: HEAD } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.mode, 'auto_merge');
  const gql = calls.find((c) => c.url.endsWith('/graphql'));
  const sent = JSON.parse(gql.init.body);
  assert.match(sent.query, /enablePullRequestAutoMerge/);
  assert.deepEqual(sent.variables, { id: 'PR_node', oid: HEAD });
  const e = get(id);
  assert.equal(e.status, 'approved');
  assert.equal(e.approved_by, OWNER);
  assert.equal(audits('autofix.approve').length, 1);
  assert.ok(events(id).some((x) => /Approved and published by an owner: auto-merge/.test(x.message)));
  const comment = calls.find((c) => c.url.endsWith('/issues/66/comments'));
  assert.ok(!comment.init.body.includes('@'), 'no names or emails in GitHub');
  // Twice: refused.
  assert.equal((await call(`/api/autofix/${id}/approve`, { method: 'POST', as: OWNER, body: { head_sha: HEAD } })).status, 409);
  // Then GitHub merges it: the backstop moves it on to verification.
  calls.length = 0;
  github(t, { pull: pr({ state: 'closed', merged: true, merge_commit_sha: MERGED, merged_at: new Date(T0).toISOString() }) });
  await watchFixes(env, { nowMs: T0 + 5 * 60_000, buildFn: async () => ({ checked: true, build: null }) });
  assert.equal(get(id).status, 'merged');
  assert.equal(get(id).merge_sha, MERGED);
});

test('approve: a pull request GitHub could merge straight away is merged now; a GitHub refusal keeps it waiting', async (t) => {
  const id = fix({ status: 'awaiting_approval' });
  const calls = github(t, { graphql: { errors: [{ message: 'Pull request Pull request is in clean status' }] } });
  const ok = await call(`/api/autofix/${id}/approve`, { method: 'POST', as: OWNER, body: { head_sha: HEAD } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.mode, 'merged');
  const put = calls.find((c) => c.url.endsWith('/pulls/66/merge'));
  assert.deepEqual({ ...JSON.parse(put.init.body), commit_title: undefined }, { merge_method: 'squash', sha: HEAD, commit_title: undefined });
  assert.equal(get(id).status, 'merged');
  assert.equal(get(id).merge_sha, MERGED);

  const id2 = fix({ status: 'awaiting_approval', pr_url: PR_URL });
  github(t, { graphql: { errors: [{ message: 'Auto merge is not allowed for this repository' }] } });
  const bad = await call(`/api/autofix/${id2}/approve`, { method: 'POST', as: OWNER, body: { head_sha: HEAD } });
  assert.equal(bad.status, 502);
  assert.equal(get(id2).status, 'awaiting_approval');
  assert.equal(get(id2).approved_by, null);

  const id3 = fix({ status: 'awaiting_approval' });
  github(t, { runs: { check_runs: [{ name: 'build', status: 'completed', conclusion: 'failure' }] } });
  assert.equal((await call(`/api/autofix/${id3}/approve`, { method: 'POST', as: OWNER, body: {} })).status, 409);
});

test('reject: owners only; closes the pull request, a person takes over, the closed report keeps it rejected', async (t) => {
  const id = fix({ status: 'awaiting_approval' });
  const calls = github(t);
  assert.equal((await call(`/api/autofix/${id}/reject`, { method: 'POST', as: ADMIN, body: {} })).status, 403);
  assert.equal((await call(`/api/autofix/${id}/reject`, { method: 'POST', as: OWNER, csrf: false, body: {} })).status, 403);
  const r = await call(`/api/autofix/${id}/reject`, { method: 'POST', as: OWNER, body: { reason: 'Wrong page; the link should go to the jobs board.' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.closed, true);
  const patch = calls.find((c) => (c.init.method || 'GET') === 'PATCH');
  assert.deepEqual(JSON.parse(patch.init.body), { state: 'closed' });
  const comment = calls.find((c) => c.url.endsWith('/issues/66/comments'));
  assert.ok(!comment.init.body.includes('jobs board'), 'the reason stays in Ops');
  assert.equal(get(id).status, 'owner_rejected');
  assert.equal(audits('autofix.reject').length, 1);
  const issue = env.DB.sqlite.prepare("SELECT * FROM issues WHERE source_ref = ?").get(`autofix:${id}`);
  assert.match(issue.title, /rejected by an owner/);
  // autofix-report says "failed" when the closed pull request is reported: still rejected by the owner.
  await ingest({ id, status: 'failed', actor: 'autofix-report', message: 'The pull request was closed without merging.' });
  assert.equal(get(id).status, 'owner_rejected');
  assert.ok(!subjects().some((s) => /Auto-fix failed/.test(s)));
});

test('reject: a fix whose item followed its progress ends at progress "rejected" once the item has heard (Ops only)', async (t) => {
  const id = fix({ status: 'awaiting_approval', progress_state: 'awaiting_approval' });
  github(t);
  const sent = [];
  env.FEEDBACK = { fetch: async (req) => { sent.push(await req.json()); return Response.json({ ok: true, status: 'reviewing', comment: 'public' }); } };
  assert.equal((await call(`/api/autofix/${id}/reject`, { method: 'POST', as: OWNER, body: {} })).status, 200);
  assert.deepEqual(sent.map((b) => b.event), ['rejected'], 'only the outcome event: the feedback tool takes no "rejected" progress');
  assert.equal(get(id).progress_state, 'rejected');
});

test('backstop: an open auto-fix PR with green checks and no auto-merge → awaiting approval, alerted once', async (t) => {
  const id = fix({ status: 'pr_open' });
  github(t);
  const out = await watchFixes(env, { nowMs: T0 });
  assert.equal(out.awaiting, 1);
  assert.equal(get(id).status, 'awaiting_approval');
  assert.equal(subjects().filter((s) => /waiting for your approval/.test(s)).length, 1);
  await watchFixes(env, { nowMs: T0 + 5 * 60_000 });
  assert.equal(subjects().filter((s) => /waiting for your approval/.test(s)).length, 1);
});

test('backstop: pending checks or auto-merge already on → left alone', async (t) => {
  const a = fix({ status: 'pr_open' });
  github(t, { runs: { check_runs: [{ name: 'guard', status: 'completed', conclusion: 'success' }, { name: 'build', status: 'in_progress' }] } });
  await watchFixes(env, { nowMs: T0 });
  assert.equal(get(a).status, 'pr_open');
  github(t, { pull: pr({ auto_merge: { merge_method: 'squash' } }) });
  await watchFixes(env, { nowMs: T0 });
  assert.equal(get(a).status, 'pr_open');
});

test('waiting for days is never a failure: no timeout, no revert, a reminder every 24 hours', async (t) => {
  const id = fix({ status: 'awaiting_approval', awaiting_at: new Date(T0).toISOString(), approval_reminded_at: new Date(T0).toISOString(), updated_at: new Date(T0).toISOString() });
  github(t);
  await watchFixes(env, { nowMs: T0 + 23 * H });
  assert.equal(subjects().length, 0);
  await watchFixes(env, { nowMs: T0 + 25 * H });
  assert.deepEqual(subjects().filter((s) => /^Reminder: Auto-fix waiting for your approval/.test(s)).length, 1);
  await watchFixes(env, { nowMs: T0 + 30 * H });
  assert.equal(subjects().length, 1);
  await watchFixes(env, { nowMs: T0 + 72 * H });
  assert.equal(subjects().length, 2);
  assert.equal(get(id).status, 'awaiting_approval');
  assert.ok(!events(id).some((e) => e.status === 'failed'));
});

test('an approval alert held back by the owner\'s quiet hours is sent once they end, then daily', async (t) => {
  const sid = env.DB.sqlite.prepare("INSERT INTO subscribers (email, quiet_start, quiet_end, timezone, created_by, created_at, updated_at) VALUES (?, '21:00', '06:30', 'UTC', 'x', 'x', 'x') RETURNING id").get(OWNER).id;
  assert.ok(sid);
  const night = Date.parse('2026-12-02T05:15:00Z');
  const id = fix({ status: 'pr_open' });
  github(t);
  await watchFixes(env, { nowMs: night });
  assert.equal(get(id).status, 'awaiting_approval');
  assert.equal(subjects().length, 0, 'held back: quiet hours');
  assert.equal(get(id).approval_reminded_at, null);
  await watchFixes(env, { nowMs: night + 10 * 60_000 });
  assert.equal(subjects().length, 0);
  await watchFixes(env, { nowMs: Date.parse('2026-12-02T06:35:00Z') });
  assert.deepEqual(subjects().map((s) => s.split(':')[0]), ['Auto-fix waiting for your approval']);
  await watchFixes(env, { nowMs: Date.parse('2026-12-02T12:00:00Z') });
  assert.equal(subjects().length, 1);
  // 24 hours after the owner was actually told: a reminder.
  await watchFixes(env, { nowMs: Date.parse('2026-12-03T06:30:00Z') });
  assert.equal(subjects().length, 1);
  await watchFixes(env, { nowMs: Date.parse('2026-12-03T06:40:00Z') });
  assert.equal(subjects().length, 2);
  assert.match(subjects()[1], /^Reminder: /);
});

test('overview and daily digest list fixes waiting for approval', async () => {
  fix({ status: 'awaiting_approval', awaiting_at: new Date(T0).toISOString() });
  const o = await call('/api/overview');
  assert.equal(o.data.autofix.awaiting.length, 1);
  const { maybeDailyDigest } = await import('../src/digest.js');
  env.DB.sqlite.prepare("INSERT INTO subscribers (email, created_by, created_at, updated_at) VALUES (?, 'x', 'x', 'x')").run(ADMIN);
  const sid = env.DB.sqlite.prepare('SELECT id FROM subscribers WHERE email = ?').get(ADMIN).id;
  env.DB.sqlite.prepare("INSERT INTO subscriptions (subscriber_id, event_type, channel, created_at) VALUES (?, 'daily_digest', 'email', 'x')").run(sid);
  const { getSettings } = await import('../src/settings.js');
  await maybeDailyDigest(env, await getSettings(env.DB), Date.parse('2026-12-02T23:00:00Z'));
  const digest = env.EMAIL.sent.find((m) => /Daily digest/.test(m.subject));
  assert.match(digest.text, /waiting for an owner's approval: 1/);
});

test('checksSummary: a cancelled run replaced by a newer run of the same check does not block approval', () => {
  const runs = [
    { id: 102, name: 'guard', status: 'completed', conclusion: 'success' },
    { id: 101, name: 'guard', status: 'completed', conclusion: 'cancelled' },
    { id: 100, name: 'build', status: 'completed', conclusion: 'success' },
  ];
  const s = checksSummary(runs);
  assert.equal(s.state, 'passed');
  assert.equal(s.runs.filter((r) => r.name === 'guard').length, 1);
  // The newest run still decides: a newer failure fails.
  assert.equal(checksSummary([{ id: 2, name: 'guard', status: 'completed', conclusion: 'failure' },
    { id: 1, name: 'guard', status: 'completed', conclusion: 'success' }]).state, 'failed');
});
