// The portals' automatic builder (owner's approval, 4 Dec 2026): which repository a feedback project goes to, when a
// portal counts as having a builder (only once its workflow is on main: src/builders.js), how a merged fix is verified
// (Workers Builds, or a deploy by hand: src/verify.js) and staging first before Approve and publish (src/approval.js).
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { EVENTS } from '../src/alerts.js';
import { approvalAlert, stagingOf } from '../src/approval.js';
import { targetFor, workflowStatus } from '../src/builders.js';
import { ALLOWED_REPOS, AUTOFIX_TARGETS, DEEP, FORBIDDEN_AREAS, GATE, PROJECT_REPOS, WORKERS } from '../src/checks.js';
import { decideImplement, implementRequest } from '../src/implement.js';
import { applySchema, resetSchemaCache } from '../src/schema.js';
import { decide, triageFeedback } from '../src/triage.js';
import { deploymentAfter, verdict, watchFixes } from '../src/verify.js';
import { callWorker, makeEnv, mockFetch, OWNER, TOKEN } from './helpers.js';

const PORTALS = ['Overyondrdev/digital-ads-portal', 'Overyondrdev/asset-library', 'Overyondrdev/christmass-cards',
  'Overyondrdev/marketing-request-portal', 'Overyondrdev/yondr-feedback'];
const ASSETS = 'Overyondrdev/asset-library';
const ADS = 'Overyondrdev/digital-ads-portal';
const SHA = 'e'.repeat(40);
const HEAD = 'f'.repeat(40);
const T0 = Date.parse('2026-12-04T10:00:00Z');
const MIN = 60_000;
const H = 60 * MIN;
let env;

beforeEach(async () => {
  resetSchemaCache();
  env = makeEnv();
  await applySchema(env.DB);
});

const get = (id) => env.DB.sqlite.prepare('SELECT * FROM autofixes WHERE id = ?').get(id);
const events = (id) => env.DB.sqlite.prepare('SELECT * FROM autofix_events WHERE autofix_id = ? ORDER BY id').all(id);
const subjects = () => env.EMAIL.sent.map((m) => m.subject);
function fix(over = {}) {
  const f = { repo: ASSETS, title: 'Fix the download button', status: 'merged', merge_sha: SHA, merged_at: new Date(T0).toISOString(),
    pr_url: `https://github.com/${ASSETS}/pull/66`, feedback_id: 3, project: 'assets', severity: 'normal', classification: 'objective',
    payload: JSON.stringify({ feedback_id: 3, type: 'bug', message: 'The download button does nothing.', url: 'https://assets.overyondrdev.com/a/1' }),
    created_at: new Date(T0 - H).toISOString(), updated_at: new Date(T0 - H).toISOString(), ...over };
  const keys = Object.keys(f);
  return env.DB.sqlite.prepare(`INSERT INTO autofixes (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')}) RETURNING id`).get(...keys.map((k) => f[k])).id;
}
const seedWorkflows = (map, at = Date.now()) => env.DB.sqlite.prepare("INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('_implement_support', ?, 'x', 'x')")
  .run(JSON.stringify(Object.fromEntries(Object.entries(map).map(([r, v]) => [r, { ...v, at }]))));

// ---------------------------------------------------------------------------------------------- the mapping
test('every portal maps to a repository Ops may use, with its live site, Worker, deploy, checks and staging', () => {
  const checkIds = new Set([...GATE.map((g) => g.id), ...DEEP.checks.map((d) => d.id)]);
  const workers = new Set(WORKERS.map((w) => w.worker));
  for (const repo of new Set(Object.values(PROJECT_REPOS))) {
    assert.ok(ALLOWED_REPOS.includes(repo), `${repo} in ALLOWED_REPOS (revert PRs, the log)`);
    assert.ok(AUTOFIX_TARGETS[repo], `${repo} has an auto-fix target`);
  }
  assert.equal(PROJECT_REPOS.assets, ASSETS);
  assert.equal(PROJECT_REPOS.ads, ADS);
  assert.equal(PROJECT_REPOS.requests, 'Overyondrdev/marketing-request-portal');
  assert.equal(PROJECT_REPOS.cards, 'Overyondrdev/christmass-cards');
  assert.equal(PROJECT_REPOS.feedback, 'Overyondrdev/yondr-feedback');
  for (const repo of PORTALS) {
    const t = AUTOFIX_TARGETS[repo];
    assert.equal(t.workflow, 'main', `${repo}: a builder only once its workflow is on main`);
    assert.ok(workers.has(t.worker), `${repo}: Worker ${t.worker} is watched`);
    assert.ok(['builds', 'deployment'].includes(t.deploy), repo);
    assert.match(t.live, /^https:\/\/[a-z-]+\.overyondrdev\.com(\/|$)/, repo);
    assert.ok(t.gates.length >= 2 && t.gates.every((g) => checkIds.has(g)), `${repo}: gates ${t.gates}`);
    assert.ok(t.gates.some((g) => g.startsWith('deep:')), `${repo}: its database check counts too`);
    assert.ok(t.gates.some((g) => GATE.find((x) => x.id === g && new URL(x.url).host === new URL(t.live).host)), `${repo}: the live host's sign-in check`);
    assert.ok(GATE.some((g) => g.id.startsWith('gate:staging-') && new URL(g.url).host === new URL(t.staging).host), `${repo}: staging ${t.staging} is a watched twin`);
    assert.ok(FORBIDDEN_AREAS[repo] && /sign-in/.test(FORBIDDEN_AREAS[repo]) && /GitHub workflows/.test(FORBIDDEN_AREAS[repo]), `${repo}: forbidden areas for the owner`);
  }
  // Workers Builds deploys these on merge; the others are deployed by hand (or not certainly by Workers Builds).
  assert.equal(AUTOFIX_TARGETS[ADS].deploy, 'builds');
  assert.equal(AUTOFIX_TARGETS['Overyondrdev/christmass-cards'].deploy, 'builds');
  for (const r of [ASSETS, 'Overyondrdev/yondr-feedback', 'Overyondrdev/marketing-request-portal']) assert.equal(AUTOFIX_TARGETS[r].deploy, 'deployment', r);
  // Ops itself never gets a builder: it watches and approves the builder's work.
  assert.equal(AUTOFIX_TARGETS['Overyondrdev/yondr-ops'].workflow, false);
  assert.ok(EVENTS.autofix_deploy_needed && EVENTS.autofix_deploy_needed.ownerForced);
});

// ---------------------------------------------------------------------------------------------- builder on main?
test('workflowStatus reads autofix.yml on main once an hour; 404 = no builder yet; owner-request mode from its marker', async (t) => {
  env.GITHUB_TOKEN = 'gh-test';
  let file = null;
  const calls = mockFetch(t, (url) => {
    if (new URL(url).pathname.endsWith('/contents/.github/workflows/autofix.yml')) {
      return file ? Response.json({ content: btoa(file) }) : Response.json({ message: 'Not Found' }, { status: 404 });
    }
    return Response.json({ message: 'nope' }, { status: 500 });
  });
  assert.deepEqual(await workflowStatus(env, ASSETS, { nowMs: T0 }), { exists: false, ok: false });
  assert.equal((await targetFor(env, ASSETS, { nowMs: T0 })).workflow, false);
  assert.equal(calls.length, 1, 'remembered for an hour');
  // The owner merges the workflow PR: picked up within the hour, no Ops change needed.
  file = 'name: Auto-fix\n# <!-- yondr-ops:mode=implement -->\n';
  assert.equal((await targetFor(env, ASSETS, { nowMs: T0 + 30 * MIN })).workflow, false);
  assert.deepEqual(await workflowStatus(env, ASSETS, { nowMs: T0 + 61 * MIN }), { exists: true, ok: true });
  assert.equal((await targetFor(env, ASSETS, { nowMs: T0 + 62 * MIN })).workflow, true);
  // V1/V2 never need the lookup; Ops never has a builder; unknown repositories are null.
  calls.length = 0;
  assert.equal((await targetFor(env, 'Overyondrdev/overyondr-website-v1')).workflow, true);
  assert.equal((await targetFor(env, 'Overyondrdev/yondr-ops')).workflow, false);
  assert.equal(await targetFor(env, 'Overyondrdev/nope'), null);
  assert.equal(calls.length, 0);
  // A GitHub hiccup (not a 404) keeps the last answer.
  file = null;
  mockFetch(t, () => Response.json({ message: 'Server Error' }, { status: 502 }));
  assert.deepEqual(await workflowStatus(env, ASSETS, { nowMs: T0 + 3 * H }), { exists: true, ok: true });
  // No GITHUB_TOKEN: no builder for a portal.
  delete env.GITHUB_TOKEN;
  assert.equal((await targetFor(env, ADS, { nowMs: T0 })).workflow, false);
});

test('triage: an objective portal bug goes to a person until the workflow is on main, then to the builder', async () => {
  const settings = { autofix_enabled: true, autofix_max_per_hour: 3 };
  const item = { type: 'bug', priority: 'normal', project: 'ads' };
  const objective = { classification: 'objective', reason: 'A broken link.' };
  const before = decide({ item, repo: ADS, target: await targetFor(env, ADS), classification: objective, settings });
  assert.equal(before.status, 'triaged');
  assert.match(before.message, /doesn't have the auto-fix workflow yet/);
  seedWorkflows({ [ADS]: { ok: true, exists: true } });
  env.GITHUB_TOKEN = 'gh-test';
  const after = decide({ item, repo: ADS, target: await targetFor(env, ADS), classification: objective, settings });
  assert.equal(after.status, 'queued');
});

test('triageFeedback for a portal project without the workflow on main: triaged for a person, no issue', async () => {
  const r = await triageFeedback(env, { feedback_id: 41, type: 'bug', priority: 'critical', project: 'requests', message: 'Submitting a request shows an error.',
    url: 'https://requests.overyondrdev.com/new' }, { nowMs: T0, classifyFn: async () => ({ classification: 'objective', reason: 'An error.' }) });
  assert.ok(r.status < 300, String(r.status));
  const e = env.DB.sqlite.prepare('SELECT * FROM autofixes WHERE feedback_id = 41').get();
  assert.equal(e.repo, 'Overyondrdev/marketing-request-portal');
  assert.equal(e.status, 'triaged');
  assert.equal(e.issue_url, null);
});

test('Implement on a portal: "Send it to the team" until its workflow is on main; then it builds', async () => {
  const settings = { autofix_enabled: true };
  const clarity = { ok: true, clear: true, forbidden: false, questions: [] };
  const item = { project: 'cards', type: 'idea', title: 'Bigger buttons' };
  const off = decideImplement({ item, repo: 'Overyondrdev/christmass-cards', target: { ...AUTOFIX_TARGETS['Overyondrdev/christmass-cards'], workflow: false }, clarity, settings });
  assert.equal(off.state, 'no_workflow');
  const on = decideImplement({ item, repo: 'Overyondrdev/christmass-cards', target: { ...AUTOFIX_TARGETS['Overyondrdev/christmass-cards'], workflow: true }, clarity, supports: true, settings });
  assert.equal(on.state, 'build');
  // Through the API path: the resolved target decides (no workflow on main → no_workflow).
  const r = await implementRequest(env, { feedback_id: 52, type: 'idea', priority: 'normal', project: 'assets', title: 'Show file sizes',
    message: 'Show each file size on the download panel.', validity_ack: true }, { nowMs: T0, clarifyFn: async () => clarity, targetFn: async (_e, repo) => ({ ...AUTOFIX_TARGETS[repo], workflow: false }) });
  assert.equal(r.body.state, 'no_workflow', JSON.stringify(r.body));
  assert.match(r.body.message, /Asset Library/);
});

// ---------------------------------------------------------------------------------------------- verification
test('deploymentAfter: the first deployment of the Worker after the merge', async () => {
  const list = [{ created_on: '2026-12-04T11:30:00Z' }, { created_on: '2026-12-04T10:20:00Z' }, { created_on: '2026-12-04T09:00:00Z' }];
  const r = await deploymentAfter({ CF_API_TOKEN: 'x' }, 'yondr-asset-library', new Date(T0).toISOString(), { listFn: async () => list });
  assert.deepEqual(r, { checked: true, build: { outcome: 'success', created_on: '2026-12-04T10:20:00Z' } });
  assert.equal((await deploymentAfter({ CF_API_TOKEN: 'x' }, 'w', new Date(T0 + 2 * H).toISOString(), { listFn: async () => list })).build, null);
  assert.equal((await deploymentAfter({}, 'w', 'x')).checked, false);
});

test('verdict for a repository deployed by hand: never verified before a deployment; a reminder after 45 minutes', () => {
  const e = { repo: ASSETS, merge_sha: SHA, merged_at: new Date(T0).toISOString(), deployed_at: null };
  const none = { checked: true, build: null };
  assert.equal(verdict(e, none, [], { nowMs: T0 + 10 * MIN, deploy: 'deployment' }).action, 'wait');
  const late = verdict(e, none, [], { nowMs: T0 + 3 * H, deploy: 'deployment' });
  assert.equal(late.action, 'deploy_needed');
  assert.match(late.reason, /No deployment/);
  // Unwatchable (no CF token) is never taken as live either.
  assert.equal(verdict(e, { checked: false, reason: 'no token.' }, [], { nowMs: T0 + 5 * H, deploy: 'deployment' }).action, 'deploy_needed');
  const dep = verdict(e, { checked: true, build: { outcome: 'success', created_on: '2026-12-04T11:00:00Z' } }, [], { nowMs: T0 + 2 * H, deploy: 'deployment' });
  assert.equal(dep.action, 'deployed');
  assert.match(dep.detail, /deployed at 2026-12-04 11:00 UTC/);
  const live = { ...e, deployed_at: '2026-12-04T11:00:00.000Z' };
  assert.equal(verdict(live, { checked: true, build: { outcome: 'success' } }, [], { nowMs: T0 + 70 * MIN, deploy: 'deployment' }).action, 'wait');
  const v = verdict(live, { checked: true, build: { outcome: 'success' } }, [], { nowMs: T0 + 80 * MIN, deploy: 'deployment' });
  assert.equal(v.action, 'verified');
  assert.match(v.detail, /Asset Library \(database via the Worker\)/);
});

test('watchFixes, deployed by hand: owners reminded once a day while it waits, then deployed → verified', async () => {
  const id = fix();
  let deployment = null;
  const deployFn = async () => ({ checked: true, build: deployment });
  const buildFn = async () => { throw new Error('Workers Builds must not be asked for a hand-deployed repository'); };
  // A site check that fails before the fix is live is not the fix's doing: no revert.
  env.DB.sqlite.prepare("INSERT INTO check_state (check_id, site, status, since, last_run, detail) VALUES ('gate:assets', 'Asset Library', 'fail', ?, ?, 'x')")
    .run(new Date(T0 + MIN).toISOString(), new Date(T0 + MIN).toISOString());
  await watchFixes(env, { nowMs: T0 + 20 * MIN, deployFn, buildFn });
  assert.equal(get(id).status, 'merged');
  assert.equal(get(id).revert_pr_url, null);
  const r1 = await watchFixes(env, { nowMs: T0 + 50 * MIN, deployFn, buildFn });
  assert.equal(r1.deploy_needed, 1);
  assert.ok(get(id).deploy_reminded_at);
  assert.ok(events(id).some((e) => /Merged but not live yet: .*npm run deploy/.test(e.message)));
  assert.ok(subjects().some((s) => /Auto-fix merged, waiting for a deploy/.test(s)), subjects().join(' | '));
  const sent = env.EMAIL.sent.length;
  await watchFixes(env, { nowMs: T0 + 3 * H, deployFn, buildFn });
  assert.equal(env.EMAIL.sent.length, sent, 'not again within 24 hours');
  await watchFixes(env, { nowMs: T0 + 26 * H, deployFn, buildFn });
  assert.ok(env.EMAIL.sent.length > sent && /Reminder: /.test(subjects().at(-1)), 'reminded after 24 hours');
  // Someone deploys; the old failure is cleared before it.
  env.DB.sqlite.prepare("UPDATE check_state SET status = 'ok' WHERE check_id = 'gate:assets'").run();
  deployment = { outcome: 'success', created_on: new Date(T0 + 27 * H).toISOString() };
  await watchFixes(env, { nowMs: T0 + 27 * H + 5 * MIN, deployFn, buildFn });
  assert.equal(get(id).status, 'deployed');
  await watchFixes(env, { nowMs: T0 + 27 * H + 25 * MIN, deployFn, buildFn });
  assert.equal(get(id).status, 'verified');
  assert.match(get(id).verify_detail, /Asset Library/);
});

test('watchFixes, Workers Builds portal: the build of the merge commit is watched as for the website', async () => {
  const id = fix({ repo: ADS, project: 'ads', pr_url: `https://github.com/${ADS}/pull/66` });
  const seen = [];
  const buildFn = async (_env, w, sha) => { seen.push([w, sha]); return { checked: true, build: { outcome: 'success' } }; };
  await watchFixes(env, { nowMs: T0 + 5 * MIN, buildFn, deployFn: async () => { throw new Error('not for Workers Builds'); } });
  assert.deepEqual(seen, [['yondr-ad-portal', SHA]]);
  assert.equal(get(id).status, 'deployed');
});

// ---------------------------------------------------------------------------------------------- staging first
test('staging first: the alert and the details say where; approving needs the owner to confirm it', async (t) => {
  assert.equal(stagingOf({ repo: 'Overyondrdev/overyondr-website-v1', id: 1 }), null);
  const s = stagingOf({ repo: ASSETS, id: 12 });
  assert.equal(s.url, 'https://staging-assets.overyondrdev.com');
  assert.match(s.how, /autofix\/ops-12 .*npm run deploy:staging/);
  assert.match(approvalAlert({ repo: ASSETS, id: 12, title: 'x', payload: '{}' }).detail, /Staging first: .*staging-assets/);

  const id = fix({ status: 'awaiting_approval', merge_sha: null, merged_at: null });
  env.GITHUB_TOKEN = 'gh-test';
  const pull = { number: 66, html_url: `https://github.com/${ASSETS}/pull/66`, title: 'Auto-fix: x', state: 'open', merged: false, draft: false, auto_merge: null,
    node_id: 'PR_node', head: { sha: HEAD }, mergeable_state: 'blocked', additions: 1, deletions: 1, changed_files: 1 };
  mockFetch(t, (url, init) => {
    const p = new URL(url).pathname;
    const m = init.method || 'GET';
    if (m === 'GET' && p.endsWith('/pulls/66')) return Response.json(pull);
    if (m === 'GET' && p.endsWith('/pulls/66/files')) return Response.json([{ filename: 'public/js/detail.js', status: 'modified', additions: 1, deletions: 1 }]);
    if (m === 'GET' && p.includes('/check-runs')) return Response.json({ check_runs: [{ name: 'guard', status: 'completed', conclusion: 'success' }, { name: 'build', status: 'completed', conclusion: 'success' }] });
    if (m === 'POST' && p === '/graphql') return Response.json({ data: {} });
    if (m === 'POST' && p.endsWith('/comments')) return Response.json({ id: 1 });
    return Response.json({ message: 'not found' }, { status: 404 });
  });
  const d = (await callWorker(env, worker, `/api/autofix/${id}/approval`)).data;
  assert.equal(d.staging.url, 'https://staging-assets.overyondrdev.com');
  const no = await callWorker(env, worker, `/api/autofix/${id}/approve`, { method: 'POST', as: OWNER, body: { head_sha: HEAD } });
  assert.equal(no.status, 409);
  assert.equal(no.data.staging, true);
  assert.equal(get(id).status, 'awaiting_approval');
  const ok = await callWorker(env, worker, `/api/autofix/${id}/approve`, { method: 'POST', as: OWNER, body: { head_sha: HEAD, staging_checked: true } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(get(id).status, 'approved');
  const audit = env.DB.sqlite.prepare("SELECT detail FROM audit WHERE action = 'autofix.approve'").get();
  assert.equal(JSON.parse(audit.detail).staging_checked, true);
});

test('a portal workflow reporting progress is accepted (asset-library is an allowed repository)', async () => {
  const res = await worker.fetch(new Request('https://ops.overyondrdev.com/api/autofix/events', { method: 'POST', headers: { 'content-type': 'application/json', 'x-ops-token': TOKEN },
    body: JSON.stringify({ repo: ASSETS, title: 'Manual entry', status: 'fixing', actor: 'test', message: 'Started.' }) }), env, {});
  assert.ok(res.status < 300, String(res.status));
});
