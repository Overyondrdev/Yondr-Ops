// The feedback ↔ auto-fix loop (src/feedbackloop.js): closing / deleting / reopening a feedback item, and telling the
// feedback tool when a fix is verified, reverted or rejected (through its API over the FEEDBACK binding, never its DB).
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { closureAction, runFeedbackLoop, syncFeedback } from '../src/feedbackloop.js';
import { applySchema, resetSchemaCache } from '../src/schema.js';
import { callWorker, makeEnv, mockFetch, OWNER, TOKEN } from './helpers.js';

const BASE = 'https://ops.overyondrdev.com';
const V1 = 'Overyondrdev/overyondr-website-v1';
const PR_URL = `https://github.com/${V1}/pull/66`;
let env;
let calls;
let answer;

beforeEach(async () => {
  resetSchemaCache();
  env = makeEnv();
  await applySchema(env.DB);
  calls = [];
  answer = () => Response.json({ ok: true, duplicate: false, status: 'done', comment: 'public' });
  // The feedback tool's Worker over the service binding.
  env.FEEDBACK = { fetch: async (req) => { calls.push({ url: req.url, method: req.method, headers: Object.fromEntries(req.headers), body: await req.json() }); return answer(req); } };
});

const ingest = (body) => worker.fetch(new Request(`${BASE}/api/autofix/feedback`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ops-token': TOKEN }, body: JSON.stringify(body) }), env, {})
  .then(async (r) => ({ status: r.status, data: await r.json() }));
const get = (id) => env.DB.sqlite.prepare('SELECT * FROM autofixes WHERE id = ?').get(id);
const events = (id) => env.DB.sqlite.prepare('SELECT * FROM autofix_events WHERE autofix_id = ? ORDER BY id').all(id);
const report = (over = {}) => ({ feedback_id: 7, type: 'bug', priority: 'normal', message: 'The careers link goes nowhere.', project: 'portal', status: 'wont_do', reason: 'status', ...over });

function fix(over = {}) {
  const f = { repo: V1, title: 'Fix the careers link', status: 'queued', feedback_id: 7, project: 'portal', severity: 'normal', classification: 'objective',
    payload: JSON.stringify({ feedback_id: 7, type: 'bug', message: 'x' }), created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', ...over };
  const keys = Object.keys(f);
  return env.DB.sqlite.prepare(`INSERT INTO autofixes (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')}) RETURNING id`).get(...keys.map((k) => f[k])).id;
}

test('closureAction: cancel what hasn’t started, mark what is under way, note what is finished, retriage when reopened', () => {
  assert.equal(closureAction(null, 'wont_do').action, 'none');
  assert.equal(closureAction(null, 'reviewing').action, 'retriage');
  assert.equal(closureAction({ status: 'queued', feedback_id: 1 }, 'wont_do').action, 'cancel');
  assert.equal(closureAction({ status: 'triaged', feedback_id: 1 }, 'deleted').action, 'cancel');
  for (const s of ['fixing', 'pr_open', 'checks_failed', 'awaiting_approval', 'approved']) assert.equal(closureAction({ status: s, feedback_id: 1 }, 'done').action, 'mark', s);
  assert.equal(closureAction({ status: 'awaiting_approval', feedback_id: 1, feedback_closed_as: 'done' }, 'done').action, 'none', 'told once');
  for (const s of ['merged', 'deployed', 'verified', 'reverted', 'failed', 'owner_rejected', 'rejected']) assert.equal(closureAction({ status: s, feedback_id: 1 }, 'wont_do').action, 'note', s);
  assert.equal(closureAction({ status: 'cancelled', feedback_id: 1 }, 'planned').action, 'retriage');
  assert.equal(closureAction({ status: 'awaiting_approval', feedback_id: 1, feedback_closed_at: 'x' }, 'reviewing').action, 'unmark');
  assert.equal(closureAction({ status: 'queued', feedback_id: 1 }, 'reviewing').action, 'none');
});

test('Won’t do on a queued fix cancels it; nothing else happens', async () => {
  const id = fix();
  const r = await ingest(report());
  assert.equal(r.status, 200);
  assert.equal(r.data.decision, 'cancel');
  const e = get(id);
  assert.equal(e.status, 'cancelled');
  assert.equal(e.feedback_closed_as, 'wont_do');
  assert.match(events(id).at(-1).message, /closed \(Won’t do\).*cancelled/);
  assert.equal(env.EMAIL.sent.length, 0, 'no alert: nothing had started');
});

test('deleting the item cancels a triaged fix; reopening a cancelled one triages it again', async () => {
  const id = fix({ status: 'triaged', classification: 'subjective' });
  await ingest(report({ status: 'deleted', reason: 'deleted' }));
  assert.equal(get(id).status, 'cancelled');
  const r = await ingest(report({ status: 'reviewing', reason: 'status', type: 'design' }));
  assert.equal(r.status, 200);
  assert.equal(get(id).status, 'rejected', 'triaged again by the normal rules (a design note is not a bug)');
  assert.equal(get(id).feedback_closed_at, null);
});

test('closing an item whose fix waits for approval: marked, owners alerted once, approve needs an explicit confirmation', async () => {
  const id = fix({ status: 'awaiting_approval', pr_url: PR_URL });
  const r = await ingest(report({ status: 'done' }));
  assert.equal(r.data.decision, 'mark');
  const e = get(id);
  assert.equal(e.status, 'awaiting_approval', 'nothing is stopped, merged or closed automatically');
  assert.equal(e.feedback_closed_as, 'done');
  const alerts = env.EMAIL.sent.filter((m) => /Feedback closed while its auto-fix is under way/.test(m.subject));
  assert.equal(alerts.length, 1);
  assert.deepEqual([].concat(alerts[0].to), [OWNER]);
  await ingest(report({ status: 'done' }));
  assert.equal(env.EMAIL.sent.filter((m) => /Feedback closed/.test(m.subject)).length, 1, 'told once');
  const ap = await callWorker(env, worker, `/api/autofix/${id}/approve`, { method: 'POST', as: OWNER, body: { head_sha: 'b'.repeat(40) } });
  assert.equal(ap.status, 409);
  assert.equal(ap.data.feedback_closed, true);
  const details = await callWorker(env, worker, `/api/autofix/${id}/approval`, { as: OWNER });
  assert.equal(details.data.bug.feedback_closed.as, 'done');
  // Reopened: the mark goes.
  await ingest(report({ status: 'reviewing' }));
  assert.equal(get(id).feedback_closed_at, null);
});

test('a verified fix updates the feedback item through its API: token, CSRF header, ops Origin; logged and audited', async () => {
  const id = fix({ status: 'verified', merged_at: '2026-12-03T14:00:00Z', deployed_at: '2026-12-03T14:05:00Z' });
  const r = await syncFeedback(env, get(id), 'verified');
  assert.equal(r.ok, true);
  assert.equal(calls.length, 1);
  const c = calls[0];
  assert.equal(c.url, 'https://feedback.overyondrdev.com/api/ops/autofix');
  assert.equal(c.method, 'POST');
  assert.equal(c.headers['x-ops-token'], TOKEN);
  assert.equal(c.headers['x-yondr-feedback'], '1');
  assert.equal(c.headers.origin, 'https://ops.overyondrdev.com');
  assert.deepEqual(c.body, { feedback_id: 7, autofix_id: id, event: 'verified', live_since: '2026-12-03T14:05:00Z' });
  assert.match(events(id).at(-1).message, /Feedback item #7 updated in the feedback tool: status Done/);
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM audit WHERE action = 'feedback.autofix_sync'").get().n, 1);
  assert.equal(env.FEEDBACK_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM activity').get().n, 0, 'FEEDBACK_DB is never written');
});

test('a failed feedback update is retried by the 5-minute run; a 404 gives up; waiting author emails are nudged', async () => {
  const id = fix({ status: 'reverted' });
  answer = () => Response.json({ error: 'down' }, { status: 503 });
  const r = await syncFeedback(env, get(id), 'reverted');
  assert.equal(r.retry, true);
  assert.equal(get(id).feedback_sync_pending, 'reverted');
  answer = (req) => (req.url.endsWith('/notify') ? Response.json({ ok: true, sent: 0 }) : Response.json({ ok: true, status: 'reviewing', comment: 'public' }));
  const loop = await runFeedbackLoop(env);
  assert.equal(loop.retried, 1);
  assert.equal(get(id).feedback_sync_pending, null);
  assert.deepEqual(calls.map((c) => c.url.split('/').pop()), ['autofix', 'autofix', 'notify']);
  answer = () => Response.json({ error: 'No such feedback item.' }, { status: 404 });
  const gone = await syncFeedback(env, get(id), 'rejected');
  assert.equal(gone.retry, false);
  assert.equal(get(id).feedback_sync_pending, null);
});

test('an owner’s Reject sends the item back to the feedback tool as "rejected"', async (t) => {
  const id = fix({ status: 'awaiting_approval', pr_url: PR_URL });
  env.GITHUB_TOKEN = 'gh-test';
  mockFetch(t, (url, init) => (init.method === 'PATCH' ? Response.json({ state: 'closed' }) : Response.json({ id: 1 })));
  const r = await callWorker(env, worker, `/api/autofix/${id}/reject`, { method: 'POST', as: OWNER, body: { reason: 'not needed' } });
  assert.equal(r.status, 200);
  const sync = calls.find((c) => c.url.endsWith('/api/ops/autofix'));
  assert.equal(sync.body.event, 'rejected');
  assert.equal(sync.body.feedback_id, 7);
});

test('without OPS_INGEST_TOKEN nothing is sent and the timeline says why', async () => {
  delete env.OPS_INGEST_TOKEN;
  const id = fix({ status: 'verified' });
  const r = await syncFeedback(env, get(id), 'verified');
  assert.equal(r.skipped, 'no token');
  assert.equal(calls.length, 0);
  assert.match(events(id).at(-1).message, /OPS_INGEST_TOKEN/);
});
