// An owner's Implement (src/implement.js): the ambiguity check (questions, no issue), answers → an issue with the brief,
// no personal data, forbidden areas, repositories without the workflow, the kill switch, the budget, the owner's
// approval still required, and progress back to the feedback item. GitHub and the feedback tool are mocked.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { applySchema, resetSchemaCache } from '../src/schema.js';
import { setSetting } from '../src/settings.js';
import { buildBrief, decideImplement, forbiddenHint, implementIssueBody, implementRequest, parseClarity, progressState, sweepProgress, validateImplement } from '../src/implement.js';
import { parkedAlert, remindParked } from '../src/parked.js';
import { ADMIN, callWorker, makeEnv, mockFetch, OWNER, subscribe, TOKEN } from './helpers.js';

const BASE = 'https://ops.overyondrdev.com';
const V1 = 'Overyondrdev/overyondr-website-v1';
const NOW = Date.parse('2026-12-04T10:00:00Z');
let env;
let fb; // what the feedback tool was told

beforeEach(async () => {
  resetSchemaCache();
  fb = [];
  env = makeEnv({ GITHUB_TOKEN: 'gh-test' });
  env.FEEDBACK = { fetch: async (req) => { fb.push(await req.json()); return Response.json({ ok: true }); } };
  await applySchema(env.DB);
  await setSetting(env.DB, 'autofix_enabled', true, 'test');
});

const ON = { autofix_enabled: true, autofix_max_per_hour: 3 };
const item = (over = {}) => ({ feedback_id: 12, project: 'v2', type: 'design', priority: 'normal', title: 'Team section looks off',
  message: 'The team section on /about looks a bit off, can we make it nicer?', url: 'https://v2.overyondrdev.com/about', path: '/about', page_title: 'About',
  section: { heading: 'Our team', trail: ['About', 'Our team'] }, screenshots: ['/api/attachments/abc-1'], ...over });
const UNCLEAR = { clear: false, interpretation: 'Tidy up the team section on /about.', forbidden: false, forbidden_reason: null, brief: null,
  questions: [{ text: 'What looks off?', options: ['Photos are different sizes', 'Uneven spacing'] }, { text: 'How should it look?', options: ['Equal grid', 'Keep layout'] }] };
const CLEAR = { clear: true, interpretation: 'Show the team photos in an equal-size grid.', questions: [], forbidden: false, forbidden_reason: null,
  brief: { goal: 'Equal-size team photos on /about.', changes: ['Make the team photos the same size in a 3-column grid (1 column at 375 px).'], done_when: ['All team photos are the same size.'] } };
const ai = (answer) => async () => parseClarity({ response: JSON.stringify(answer) });
const supported = async () => true;

/** A GitHub that accepts issues and labels. */
function github(t) {
  const issues = [];
  const calls = mockFetch(t, (url, init) => {
    const p = new URL(url).pathname;
    if (init.method === 'POST' && /\/repos\/Overyondrdev\/[\w-]+\/issues$/.test(p)) {
      const b = JSON.parse(init.body);
      issues.push({ number: 200 + issues.length, repo: p.split('/')[3], ...b });
      return Response.json({ number: 200 + issues.length - 1, html_url: `https://github.com/Overyondrdev/${p.split('/')[3]}/issues/${200 + issues.length - 1}` }, { status: 201 });
    }
    if (init.method === 'POST' && /\/issues\/\d+\/labels$/.test(p)) { issues[issues.length - 1].labels = JSON.parse(init.body).labels; return Response.json([]); }
    return Response.json({ message: `unexpected ${init.method} ${url}` }, { status: 500 });
  });
  return { issues, calls };
}
const rows = () => env.DB.sqlite.prepare('SELECT * FROM autofixes ORDER BY id').all();

test('pure: validation, forbidden hints, progress states, the decision order', () => {
  assert.match(validateImplement({ ...item(), mode: 'nope' }).error, /mode/);
  const v = validateImplement({ ...item(), answers: [{ question: 'Q?', answer: 'call 07700 900123 or ada.owner@overyondr.com' }, { question: '', answer: 'x' }] });
  assert.equal(v.answers.length, 1);
  assert.doesNotMatch(v.answers[0].answer, /@|07700/);
  assert.deepEqual(forbiddenHint('Please make the login page remember me'), { hit: true, area: 'sign-in' });
  assert.equal(forbiddenHint('Add a redirect from /old to /new').area, 'configuration');
  assert.equal(forbiddenHint('Make the section headings bigger').hit, false);
  assert.equal(progressState({ status: 'fixing' }), 'building');
  assert.equal(progressState({ status: 'awaiting_approval' }), 'awaiting_approval');
  assert.equal(progressState({ status: 'merged' }), 'publishing');
  assert.equal(progressState({ status: 'verified' }), null, 'an item that never followed progress gets live from the verified event only');
  assert.equal(progressState({ status: 'verified', progress_state: 'publishing' }), 'live');
  assert.equal(progressState({ status: 'verified', progress_state: 'publishing', feedback_sync_pending: 'verified' }), null, 'not before the verified event reached the item');
  assert.equal(progressState({ status: 'reverted', progress_state: 'live' }), 'reverted');
  assert.equal(progressState({ status: 'owner_rejected', progress_state: 'awaiting_approval' }), 'rejected');
  assert.equal(progressState({ status: 'reverted' }), null, 'only items that followed progress');
  assert.equal(progressState({ status: 'owner_rejected', progress_state: 'awaiting_approval', feedback_sync_pending: 'rejected' }), null, 'not before the rejected event reached the item');
  assert.equal(progressState({ status: 'rejected', progress_state: 'queued' }), null, 'triage\'s "not a bug" is not an owner\'s reject');
  const base = { item: item(), repo: 'Overyondrdev/overyondr-website-v2', target: { workflow: true }, settings: ON, supports: true };
  assert.equal(decideImplement({ ...base, clarity: parseClarity({ response: JSON.stringify(UNCLEAR) }) }).state, 'questions');
  assert.equal(decideImplement({ ...base, clarity: parseClarity({ response: JSON.stringify(UNCLEAR) }), round: 2, answers: [{ question: 'q', answer: 'a' }] }).state, 'build',
    'after two rounds the owner\'s answers are taken as they are');
  assert.equal(decideImplement({ ...base, clarity: { ok: false } }).state, 'questions', 'AI down and no answers: ask');
  assert.equal(decideImplement({ ...base, clarity: { ok: false }, answers: [{ question: 'q', answer: 'a' }], forbiddenText: 'change the sign-in page' }).state, 'forbidden', 'AI down: keyword hints');
  assert.equal(decideImplement({ ...base, repo: null }).state, 'no_repo');
  assert.equal(decideImplement({ ...base, clarity: parseClarity({ response: JSON.stringify(CLEAR) }), target: { workflow: false } }).state, 'no_workflow');
  assert.equal(decideImplement({ ...base, clarity: parseClarity({ response: JSON.stringify(CLEAR) }), supports: false }).state, 'needs_workflow_update');
  assert.equal(decideImplement({ ...base, clarity: parseClarity({ response: JSON.stringify(CLEAR) }), supports: false, objectiveBug: true }).state, 'build', 'objective bugs need no new mode');
  assert.equal(decideImplement({ ...base, clarity: parseClarity({ response: JSON.stringify(CLEAR) }), settings: { autofix_enabled: false } }).state, 'switched_off');
  const paused = decideImplement({ ...base, clarity: parseClarity({ response: JSON.stringify(CLEAR) }), budget: { paused: true, spent: 46, effective: 50, can_start: false } });
  assert.deepEqual([paused.state, paused.start], ['queued', false]);
  assert.match(paused.message, /\$46\.00 of \$50\.00/);
  assert.equal(parseClarity({ response: 'not json' }).ok, false);
  assert.equal(parseClarity({ response: JSON.stringify({ ...UNCLEAR, questions: Array(9).fill({ text: 'q', options: ['a', 'b', 'c', 'd', 'e'] }) }) }).questions.length, 4);
});

test('ambiguous → questions in the answer, no issue and no fix created', async (t) => {
  const gh = github(t);
  const r = await implementRequest(env, item(), { nowMs: NOW, clarifyFn: ai(UNCLEAR), supportsFn: supported });
  assert.equal(r.body.state, 'questions');
  assert.equal(r.body.questions.length, 2);
  assert.deepEqual(r.body.questions[0], { id: 'q1', text: 'What looks off?', options: ['Photos are different sizes', 'Uneven spacing'] });
  assert.match(r.body.interpretation, /team section/);
  assert.equal(r.body.round, 1);
  assert.match(r.body.estimate.line, /About \$2\.00/);
  assert.equal(gh.issues.length, 0);
  assert.equal(rows().length, 0);
  assert.equal(fb.length, 0);
});

test('answers → one issue with the brief and the owner-request marker; the feedback item hears "building"', async (t) => {
  const gh = github(t);
  let seen = null;
  const clarifyFn = async (e, it, opts) => { seen = opts; return parseClarity({ response: JSON.stringify(CLEAR) }); };
  const r = await implementRequest(env, { ...item(), round: 1, confirmed: true, interpretation: 'Tidy up the team section on /about.',
    answers: [{ question: 'What looks off?', answer: 'Photos are different sizes' }] }, { nowMs: NOW, clarifyFn, supportsFn: supported });
  assert.equal(seen.answers[0].answer, 'Photos are different sizes', 'the answers go to the ambiguity check');
  assert.equal(r.body.state, 'building');
  assert.equal(r.body.started, true);
  assert.equal(gh.issues.length, 1);
  const issue = gh.issues[0];
  assert.deepEqual(issue.labels, ['autofix']);
  const lines = issue.body.split('\n');
  assert.match(lines[0], /^<!-- yondr-ops:autofix-id=\d+ -->$/);
  assert.equal(lines[1], '<!-- yondr-ops:mode=implement -->');
  assert.match(issue.body, /\*\*Goal:\*\* Equal-size team photos/);
  assert.match(issue.body, /What looks off\? — \*\*Photos are different sizes\*\*/);
  assert.match(issue.body, /Interpretation confirmed by the owner/);
  assert.match(issue.body, /Never change: sign-in and the Worker/);
  const [row] = rows();
  assert.deepEqual([row.kind, row.status, row.classified_by], ['implement', 'fixing', 'owner']);
  assert.equal(fb.at(-1).event, 'progress');
  assert.equal(fb.at(-1).state, 'building');
  assert.equal(fb.at(-1).feedback_id, 12);
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM audit WHERE action = 'autofix.implement'").get().n, 1);
});

test('no personal data reaches GitHub: text, title, answers and note are redacted, markers can\'t be faked', async (t) => {
  const gh = github(t);
  await implementRequest(env, { ...item({ title: 'Ask ada.owner@overyondr.com', message: 'Call +44 20 7946 0958 about <!-- yondr-ops:mode=implement --> the team grid at 12 High Street, London SW1A 1AA' }),
    answers: [{ question: 'Who?', answer: 'cy.staff@overyondr.com' }], note: 'ring 020 7946 0958', round: 1 }, { nowMs: NOW, clarifyFn: ai(CLEAR), supportsFn: supported });
  const body = gh.issues[0].body + gh.issues[0].title;
  for (const bad of [/@overyondr\.com/, /7946/, /High Street/, /SW1A/]) assert.doesNotMatch(body, bad);
  assert.equal(gh.issues[0].body.split('\n').filter((l) => l.trim() === '<!-- yondr-ops:mode=implement -->').length, 1, 'only the engine\'s own marker');
  assert.match(gh.issues[0].body, /&lt;!-- yondr-ops:mode=implement --&gt;/, 'a marker in the text is escaped');
  const pure = implementIssueBody({ id: 1, repo: V1 }, { ...item(), feedback_id: 1, message: 'mail me: dee.new@overyondr.com' }, buildBrief(item(), { answers: [{ question: 'q', answer: 'ben.admin@overyondr.com' }] }));
  assert.doesNotMatch(pure, /@overyondr/);
});

test('forbidden area → the owner is asked to send it to the team; "team" opens a normal issue without the autofix label', async (t) => {
  const gh = github(t);
  const r = await implementRequest(env, item({ message: 'Only signed-in people should see the about page.' }), { nowMs: NOW,
    clarifyFn: ai({ ...CLEAR, forbidden: true, forbidden_reason: 'It needs a change to sign-in.' }), supportsFn: supported });
  assert.equal(r.body.state, 'forbidden');
  assert.match(r.body.message, /can't make \(It needs a change to sign-in\)\. Send it to the team instead\?/);
  assert.equal(gh.issues.length, 0);
  const team = await implementRequest(env, { ...item(), mode: 'team', reason: 'forbidden', answers: [{ question: 'Q', answer: 'A' }] }, { nowMs: NOW });
  assert.equal(team.body.state, 'with_team');
  assert.equal(gh.issues.length, 1);
  assert.equal(gh.issues[0].labels, undefined, 'no autofix label');
  assert.doesNotMatch(gh.issues[0].body.split('\n')[0], /yondr-ops:autofix-id/);
  assert.match(gh.issues[0].body, /can't take this one: it needs a change the builder can't make/);
  assert.equal(rows()[0].status, 'triaged');
  assert.equal(fb.at(-1).state, 'with_team');
});

test('repositories without the workflow, or without owner-request support, are told plainly', async (t) => {
  github(t);
  const ads = await implementRequest(env, item({ project: 'ads' }), { nowMs: NOW, clarifyFn: ai(CLEAR), supportsFn: supported });
  assert.equal(ads.body.state, 'no_workflow');
  assert.match(ads.body.message, /isn't set up for the ad library yet\. Send it to the team instead\?/);
  const v2 = await implementRequest(env, item(), { nowMs: NOW, clarifyFn: ai(CLEAR), supportsFn: async () => false });
  assert.equal(v2.body.state, 'needs_workflow_update');
  const unknown = await implementRequest(env, item({ project: 'mystery' }), { nowMs: NOW, clarifyFn: ai(CLEAR) });
  assert.equal(unknown.body.state, 'no_repo');
  assert.equal(rows().length, 0);
});

test('the kill switch and the budget are respected', async (t) => {
  const gh = github(t);
  await setSetting(env.DB, 'autofix_enabled', false, 'test');
  const off = await implementRequest(env, item(), { nowMs: NOW, clarifyFn: ai(CLEAR), supportsFn: supported });
  assert.equal(off.body.state, 'switched_off');
  await setSetting(env.DB, 'autofix_enabled', true, 'test');
  env.DB.sqlite.prepare("INSERT INTO autofix_costs (autofix_id, month, run_key, cost_usd, unknown, run_at) VALUES (99, '2026-12', 'r1', 46, 0, '2026-12-02T00:00:00Z')").run();
  const paused = await implementRequest(env, item(), { nowMs: NOW, clarifyFn: ai(CLEAR), supportsFn: supported });
  assert.equal(paused.body.state, 'queued');
  assert.equal(paused.body.started, false);
  assert.match(paused.body.message, /paused for this month's budget/);
  assert.equal(paused.body.estimate.paused, true);
  assert.equal(gh.issues.length, 0, 'nothing starts while paused');
  assert.equal(rows()[0].status, 'queued');
  assert.equal(fb.at(-1).state, 'queued');
});

test('approval is still required: an owner request waits for an owner, admins can\'t approve, nothing merges by itself', async (t) => {
  const gh = github(t);
  await implementRequest(env, { ...item(), round: 1 }, { nowMs: NOW, clarifyFn: ai(CLEAR), supportsFn: supported });
  const [row] = rows();
  const before = gh.calls.length;
  const r = await worker.fetch(new Request(`${BASE}/api/autofix/events`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ops-token': TOKEN },
    body: JSON.stringify({ id: row.id, status: 'awaiting_approval', pr_url: `https://github.com/${V1}/pull/77` }) }), env, {});
  assert.equal(r.status, 200);
  assert.equal(rows()[0].status, 'awaiting_approval');
  assert.ok(!gh.calls.slice(before).some((c) => /\/merge$|graphql/.test(c.url)), 'never merged or auto-merged without an approval');
  assert.equal(fb.at(-1).state, 'awaiting_approval');
  const admin = await callWorker(env, worker, `/api/autofix/${row.id}/approve`, { method: 'POST', as: ADMIN, body: {} });
  assert.equal(admin.status, 403);
  assert.equal(rows()[0].status, 'awaiting_approval');
});

test('the token endpoint: only with X-Ops-Token; an implement request is never re-triaged by later feedback edits', async (t) => {
  github(t);
  env.AI = { run: async () => ({ response: JSON.stringify(CLEAR) }) };
  const send = (path, body, token = TOKEN) => worker.fetch(new Request(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { 'x-ops-token': token } : {}) }, body: JSON.stringify(body) }), env, {});
  assert.equal((await send('/api/autofix/implement', item(), null)).status, 401);
  env.DB.sqlite.prepare("INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('_implement_support', ?, 'x', 'x')").run(JSON.stringify({ 'Overyondrdev/overyondr-website-v2': { ok: true, at: Date.now() } }));
  const ok = await send('/api/autofix/implement', { ...item(), round: 1 });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).state, 'building');
  const tri = await send('/api/autofix/feedback', { feedback_id: 12, type: 'bug', priority: 'high', project: 'v2', message: 'now a bug', reason: 'updated' });
  assert.equal((await tri.json()).decision, 'unchanged');
  assert.equal(rows()[0].kind, 'implement');
  assert.equal(rows().length, 1);
  const again = await send('/api/autofix/implement', item());
  assert.equal((await again.json()).state, 'under_way', 'a second click shows the fix under way');
});

test('progress sweep: states the feedback item hasn\'t heard yet are sent once; 5xx is retried', async () => {
  const add = (status, extra = {}) => env.DB.sqlite.prepare(`INSERT INTO autofixes (feedback_id, repo, title, status, created_at, updated_at, kind) VALUES (?, ?, 't', ?, ?, ?, ?) RETURNING id`)
    .get(extra.fid || 1, V1, status, new Date(NOW).toISOString(), new Date(NOW).toISOString(), 'implement').id;
  add('merged', { fid: 1 }); add('rejected', { fid: 2 });
  let fail = true;
  env.FEEDBACK = { fetch: async (req) => { fb.push(await req.json()); return fail ? new Response('{}', { status: 503 }) : Response.json({ ok: true }); } };
  assert.equal((await sweepProgress(env, { nowMs: NOW + 1000 })).synced, 0);
  fail = false;
  assert.equal((await sweepProgress(env, { nowMs: NOW + 1000 })).synced, 1);
  assert.equal(fb.at(-1).state, 'publishing');
  assert.equal((await sweepProgress(env, { nowMs: NOW + 1000 })).synced, 0, 'once per state');
});

test('progress sweep: a verified fix still marked publishing gets live, whatever its age (row 70, 7 Dec 2026)', async () => {
  const old = new Date(NOW - 10 * 86_400_000).toISOString();
  const add = (fid, status, progress, pending = null) => env.DB.sqlite.prepare(`INSERT INTO autofixes (feedback_id, repo, title, status, created_at, updated_at, kind, progress_state, feedback_sync_pending)
    VALUES (?, ?, 't', ?, ?, ?, 'implement', ?, ?) RETURNING id`).get(fid, V1, status, old, old, progress, pending).id;
  const stale = add(86, 'verified', 'publishing');
  const pending = add(87, 'verified', 'publishing', 'verified');
  const quiet = add(88, 'verified', null);
  env.FEEDBACK = { fetch: async (req) => { fb.push(await req.json()); return Response.json({ ok: true, duplicate: true }); } };
  const before = fb.length;
  assert.equal((await sweepProgress(env, { nowMs: NOW })).synced, 1);
  assert.deepEqual(fb.slice(before).map((b) => [b.feedback_id, b.event, b.state]), [[86, 'progress', 'live']]);
  const st = (id) => env.DB.sqlite.prepare('SELECT progress_state FROM autofixes WHERE id = ?').get(id).progress_state;
  assert.deepEqual([st(stale), st(pending), st(quiet)], ['live', 'publishing', null]);
  assert.equal((await sweepProgress(env, { nowMs: NOW })).synced, 0, 'once');
});

test('progress sweep: reverted and owner-rejected fixes end at reverted / rejected in Ops only, at most 5 a run', async () => {
  const old = new Date(NOW - 20 * 86_400_000).toISOString();
  const add = (fid, status, progress, pending = null) => env.DB.sqlite.prepare(`INSERT INTO autofixes (feedback_id, repo, title, status, created_at, updated_at, kind, progress_state, feedback_sync_pending)
    VALUES (?, ?, 't', ?, ?, ?, 'implement', ?, ?) RETURNING id`).get(fid, V1, status, old, old, progress, pending).id;
  const reverted = add(90, 'reverted', 'live');
  const rejected = add(91, 'owner_rejected', 'awaiting_approval');
  const pending = add(92, 'reverted', 'publishing', 'reverted');
  const quiet = add(93, 'owner_rejected', null);
  const more = [94, 95, 96, 97].map((fid) => add(fid, 'reverted', 'publishing'));
  env.FEEDBACK = { fetch: async (req) => { fb.push(await req.json()); return Response.json({ ok: true }); } };
  const before = fb.length;
  assert.equal((await sweepProgress(env, { nowMs: NOW })).synced, 5, 'at most 5 a run');
  assert.equal(fb.length, before, 'the feedback tool is not called: it takes no reverted/rejected progress');
  assert.equal((await sweepProgress(env, { nowMs: NOW })).synced, 1, 'the rest next run');
  const st = (id) => env.DB.sqlite.prepare('SELECT progress_state FROM autofixes WHERE id = ?').get(id).progress_state;
  assert.deepEqual([st(reverted), st(rejected), st(pending), st(quiet)], ['reverted', 'rejected', 'publishing', null]);
  assert.deepEqual(more.map(st), ['reverted', 'reverted', 'reverted', 'reverted']);
  assert.equal((await sweepProgress(env, { nowMs: NOW })).synced, 0, 'once');
});

test('parked feedback: owners are reminded once on the "remind me on" date', async () => {
  env.FEEDBACK_DB.sqlite.exec('ALTER TABLE feedback ADD COLUMN remind_on TEXT');
  env.FEEDBACK_DB.sqlite.exec(`INSERT INTO feedback (id, message, created_at, title, project, status, remind_on) VALUES
    (5, 'Look at the footer again', 'x', 'Footer idea', 'v2', 'later', '2026-12-04'),
    (6, 'Later, not yet', 'x', null, 'v1', 'later', '2026-12-20'),
    (7, 'Not parked', 'x', null, 'v1', 'new', '2026-12-01')`);
  subscribe(env, OWNER, []);
  const settings = { daily_digest_hour_utc: 8, alerts_enabled: true };
  assert.deepEqual(await remindParked(env, settings, Date.parse('2026-12-04T07:00:00Z')), { skipped: 'before the digest hour' });
  const r = await remindParked(env, settings, NOW);
  assert.equal(r.due, 1);
  const sent = env.EMAIL.sent.filter((m) => /Parked feedback is due: #5/.test(m.subject));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, OWNER);
  env.DB.sqlite.prepare("DELETE FROM settings WHERE key = '_last_parked_check'").run();
  assert.equal((await remindParked(env, settings, NOW + 3_600_000)).due, 0, 'never twice for the same date');
  assert.match(parkedAlert([{ id: 1, title: 'mail ada.owner@overyondr.com', project: 'v1', remind_on: '2026-12-04' }]).title, /\[email removed\]/);
});
